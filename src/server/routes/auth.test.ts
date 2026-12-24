import { beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createApp } from '../index.js';
import { createDb, type Db } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { listAudit } from '../services/auditService.js';
import {
  bootstrapAdmin,
  createUser,
  listUsers,
  resetThrottle,
  setPassword,
  signIn as signInDirect,
  startSession,
  userForSession,
} from '../services/userService.js';

interface Harness {
  base: string;
  close: () => Promise<void>;
  db: Db;
}

async function serve(): Promise<Harness> {
  const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
  await migrate(db);
  const app = await createApp(db);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    db,
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function post(base: string, path: string, body: unknown, cookie?: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

async function signIn(base: string, username: string, password: string): Promise<string> {
  const response = await post(base, '/api/auth/login', { username, password });
  return (response.headers.get('set-cookie') ?? '').split(';')[0]!;
}

describe('signing in', () => {
  let app: Harness;
  beforeEach(async () => {
    resetThrottle();
    app = await serve();
    await createUser(app.db, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
  });

  it('keeps everything behind a sign-in', async () => {
    // The service is on the internet once deployed; it is not a public link (§4).
    expect((await fetch(`${app.base}/api/library/item-types`)).status).toBe(401);
    expect((await post(app.base, '/api/sheets/preview', { name: 'x', itemType: 'Product', fields: [{ name: 'name' }] })).status).toBe(401);
    // The health check stays open, because Render calls it without a cookie.
    expect((await fetch(`${app.base}/healthz`)).status).toBe(200);
  });

  it('lets a known account in and remembers it', async () => {
    const cookie = await signIn(app.base, 'dale', 'a-good-long-password');
    expect(cookie).toContain('loadsheet_session=');
    const me = (await (await fetch(`${app.base}/api/auth/me`, { headers: { cookie } })).json()) as {
      user: { username: string; role: string };
    };
    expect(me.user).toMatchObject({ username: 'dale', role: 'admin' });
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie } })).status).toBe(200);
  });

  it('is case-insensitive about the username but not the password', async () => {
    expect((await post(app.base, '/api/auth/login', { username: 'DALE', password: 'a-good-long-password' })).status).toBe(200);
    expect((await post(app.base, '/api/auth/login', { username: 'dale', password: 'A-Good-Long-Password' })).status).toBe(401);
  });

  it('says the same thing whether the username or the password was wrong', async () => {
    const wrongUser = await post(app.base, '/api/auth/login', { username: 'nobody', password: 'a-good-long-password' });
    const wrongPassword = await post(app.base, '/api/auth/login', { username: 'dale', password: 'not-the-password' });
    expect(wrongUser.status).toBe(401);
    expect(wrongPassword.status).toBe(401);
    expect(await wrongUser.json()).toEqual(await wrongPassword.json());
  });

  it('slows down guessing', async () => {
    for (let attempt = 0; attempt < 8; attempt++) {
      await post(app.base, '/api/auth/login', { username: 'dale', password: `guess-${attempt}` });
    }
    const throttled = await post(app.base, '/api/auth/login', { username: 'dale', password: 'a-good-long-password' });
    expect(throttled.status).toBe(429);
  });

  it('keeps counting when the address changes, because a header can be forged', async () => {
    // Behind Render's proxy the address comes from X-Forwarded-For, which
    // anyone guessing at a password can vary from request to request. Counting
    // only per address would reset the limit every time they did.
    for (let attempt = 0; attempt < 20; attempt++) {
      const result = await signInDirect(app.db, 'dale', `guess-${attempt}`, `10.0.0.${attempt}`);
      expect(result.ok).toBe(false);
    }
    const fromSomewhereNew = await signInDirect(app.db, 'dale', 'a-good-long-password', '10.0.9.9');
    expect(fromSomewhereNew).toMatchObject({ ok: false, reason: 'throttled' });
  });

  it('ends the session on the way out', async () => {
    const cookie = await signIn(app.base, 'dale', 'a-good-long-password');
    await post(app.base, '/api/auth/logout', {}, cookie);
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie } })).status).toBe(401);
  });

  it('refuses a session for an account that has been switched off', async () => {
    const cookie = await signIn(app.base, 'dale', 'a-good-long-password');
    await createUser(app.db, { username: 'sam', password: 'another-long-password' });
    const sam = (await listUsers(app.db)).find((user) => user.username === 'sam')!;
    const samCookie = await signIn(app.base, 'sam', 'another-long-password');

    await fetch(`${app.base}/api/users/${sam.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ disabled: true }),
    });
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie: samCookie } })).status).toBe(401);
    expect((await post(app.base, '/api/auth/login', { username: 'sam', password: 'another-long-password' })).status).toBe(403);
  });
});

describe('accounts', () => {
  let app: Harness;
  let admin: string;
  beforeEach(async () => {
    resetThrottle();
    app = await serve();
    await createUser(app.db, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
    admin = await signIn(app.base, 'dale', 'a-good-long-password');
  });

  it('is only administrators who can manage them', async () => {
    await createUser(app.db, { username: 'sam', password: 'another-long-password' });
    const sam = await signIn(app.base, 'sam', 'another-long-password');
    expect((await fetch(`${app.base}/api/users`, { headers: { cookie: sam } })).status).toBe(403);
    expect((await fetch(`${app.base}/api/users`, { headers: { cookie: admin } })).status).toBe(200);
  });

  it('makes a new account change the password it was given', async () => {
    const created = await post(
      app.base,
      '/api/users',
      { username: 'jo', password: 'temporary-password', displayName: 'Jo' },
      admin,
    );
    expect(created.status).toBe(201);

    const cookie = await signIn(app.base, 'jo', 'temporary-password');
    // Signed in, but held at the door until the handed-out password is replaced.
    const blocked = await fetch(`${app.base}/api/library/item-types`, { headers: { cookie } });
    expect(blocked.status).toBe(403);
    expect((await blocked.json()) as { mustChange: boolean }).toMatchObject({ mustChange: true });

    const changed = await post(
      app.base,
      '/api/auth/password',
      { currentPassword: 'temporary-password', newPassword: 'a-password-of-my-own' },
      cookie,
    );
    expect(changed.status).toBe(200);
    const fresh = (changed.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie: fresh } })).status).toBe(200);
  });

  it('will not lock the last administrator out', async () => {
    const dale = (await listUsers(app.db)).find((user) => user.username === 'dale')!;
    const refused = await fetch(`${app.base}/api/users/${dale.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie: admin },
      body: JSON.stringify({ disabled: true }),
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining('only administrator'),
    });
  });

  it('refuses a password that is too short to be worth having', async () => {
    const response = await post(app.base, '/api/users', { username: 'jo', password: 'short' }, admin);
    expect(response.status).toBe(400);
    expect((await response.json()) as { error: string }).toMatchObject({ error: expect.stringContaining('10 characters') });
  });

  it('ends a user other sessions when their password is reset', async () => {
    await createUser(app.db, { username: 'sam', password: 'another-long-password' });
    const sam = (await listUsers(app.db)).find((user) => user.username === 'sam')!;
    const samCookie = await signIn(app.base, 'sam', 'another-long-password');
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie: samCookie } })).status).toBe(200);

    await fetch(`${app.base}/api/users/${sam.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', cookie: admin },
      body: JSON.stringify({ password: 'a-reset-password-here' }),
    });
    expect((await fetch(`${app.base}/api/library/item-types`, { headers: { cookie: samCookie } })).status).toBe(401);
  });
});

describe('changing your own password', () => {
  let app: Harness;
  let sam: string;
  beforeEach(async () => {
    resetThrottle();
    app = await serve();
    await createUser(app.db, { username: 'sam', password: 'another-long-password' });
    sam = await signIn(app.base, 'sam', 'another-long-password');
  });

  // Only some of these need an administrator, and every account costs a hash.
  const asAdmin = async (): Promise<string> => {
    await createUser(app.db, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
    return signIn(app.base, 'dale', 'a-good-long-password');
  };

  const change = (cookie: string, currentPassword: string, newPassword: string): Promise<Response> =>
    post(app.base, '/api/auth/password', { currentPassword, newPassword }, cookie);
  const reaches = async (cookie: string): Promise<number> =>
    (await fetch(`${app.base}/api/library/item-types`, { headers: { cookie } })).status;
  const signsIn = async (username: string, password: string): Promise<number> =>
    (await post(app.base, '/api/auth/login', { username, password })).status;
  const said = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

  it('lets anybody signed in replace their password, and keeps them signed in where they did it', async () => {
    const admin = await asAdmin();
    const elsewhere = await signIn(app.base, 'sam', 'another-long-password');

    const changed = await change(sam, 'another-long-password', 'a-password-of-my-own');
    expect(changed.status).toBe(200);
    const fresh = (changed.headers.get('set-cookie') ?? '').split(';')[0]!;
    // The session that made the change carries on, on a new cookie...
    expect(await reaches(fresh)).toBe(200);
    // ...and every other one is over, the cookie it was made with included.
    expect(await reaches(sam)).toBe(401);
    expect(await reaches(elsewhere)).toBe(401);

    expect(await signsIn('sam', 'another-long-password')).toBe(401);
    expect(await signsIn('sam', 'a-password-of-my-own')).toBe(200);
    // Nobody else's session was touched.
    expect(await reaches(admin)).toBe(200);
  });

  it('answers a wrong current password without ending the session', async () => {
    const refused = await change(sam, 'not-my-password-at-all', 'a-password-of-my-own');
    // Not a 401. The page reads a 401 as the session having gone and goes back
    // to ask who is signed in, which is not what a mistyped password should do.
    expect(refused.status).toBe(400);
    expect(await said(refused)).toContain('not your current password');
    expect(await reaches(sam)).toBe(200);
    expect(await signsIn('sam', 'another-long-password')).toBe(200);
    expect(await signsIn('sam', 'a-password-of-my-own')).toBe(401);
  });

  it('refuses the password the account already has', async () => {
    const same = await change(sam, 'another-long-password', 'another-long-password');
    expect(same.status).toBe(400);
    expect(await said(same)).toContain('already have');
    // Nothing happened, so nothing was ended either.
    expect(await reaches(sam)).toBe(200);
  });

  it('does not let a handed-out password be kept by changing it to itself', async () => {
    await post(app.base, '/api/users', { username: 'jo', password: 'temporary-password' }, await asAdmin());
    const jo = await signIn(app.base, 'jo', 'temporary-password');

    const kept = await change(jo, 'temporary-password', 'temporary-password');
    expect(kept.status).toBe(400);
    // Still held at the door: the password is still one somebody else knows.
    const blocked = await fetch(`${app.base}/api/library/item-types`, { headers: { cookie: jo } });
    expect(blocked.status).toBe(403);
    expect((await blocked.json()) as { mustChange: boolean }).toMatchObject({ mustChange: true });
  });

  it('holds the new password to the same rule as any other', async () => {
    const weak = await change(sam, 'another-long-password', 'short');
    expect(weak.status).toBe(400);
    expect(await said(weak)).toContain('10 characters');
    expect(await reaches(sam)).toBe(200);
    expect(await signsIn('sam', 'another-long-password')).toBe(200);
  });

  it('counts wrong guesses with the sign-in failures, and stops after enough of them', async () => {
    for (let guess = 0; guess < 8; guess += 1) {
      expect((await change(sam, `wrong-guess-number-${guess}`, 'a-password-of-my-own')).status).toBe(400);
    }
    // Even the right one is refused now, and says for how long.
    const stopped = await change(sam, 'another-long-password', 'a-password-of-my-own');
    expect(stopped.status).toBe(429);
    expect(await said(stopped)).toContain('Too many attempts');
    // It is the same count that guards the door, so the door is held as well.
    expect(await signsIn('sam', 'another-long-password')).toBe(429);
    // The session itself is untouched, and so is the password.
    expect(await reaches(sam)).toBe(200);
    resetThrottle();
    expect(await signsIn('sam', 'another-long-password')).toBe(200);
  });

  it('forgets the wrong guesses once the right password is given', async () => {
    for (let guess = 0; guess < 7; guess += 1) await change(sam, `wrong-guess-number-${guess}`, 'a-password-of-my-own');
    // Right current password, refused for another reason: it still proves who is asking.
    expect((await change(sam, 'another-long-password', 'short')).status).toBe(400);
    // Two more would have been the eighth and the one that is stopped.
    for (let guess = 0; guess < 2; guess += 1) {
      expect((await change(sam, `wrong-guess-number-${guess}`, 'a-password-of-my-own')).status).toBe(400);
    }
    expect((await change(sam, 'another-long-password', 'a-password-of-my-own')).status).toBe(200);
  });

  it('writes down a refused change, and words a real one for what it was', async () => {
    await change(sam, 'not-my-password-at-all', 'a-password-of-my-own');
    await change(sam, 'another-long-password', 'a-password-of-my-own');
    // Audit writes are not awaited by the routes that make them, by design.
    await new Promise((resolve) => setTimeout(resolve, 150));

    const refused = await listAudit(app.db, { action: 'session.passwordRefused' });
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ username: 'sam', detail: { reason: 'wrongCurrent' } });
    // Neither password goes near the log.
    const everything = JSON.stringify(await listAudit(app.db));
    expect(everything).not.toContain('not-my-password-at-all');
    expect(everything).not.toContain('a-password-of-my-own');

    const changed = await listAudit(app.db, { action: 'session.passwordChanged' });
    expect(changed).toHaveLength(1);
    expect(changed[0]!.summary).toBe('sam changed their password');
    expect(changed[0]!.detail).toMatchObject({ wasTemporary: false });
  });

  it('still says a first password was set, not changed', async () => {
    await post(
      app.base,
      '/api/users',
      { username: 'jo', password: 'temporary-password', displayName: 'Jo' },
      await asAdmin(),
    );
    const jo = await signIn(app.base, 'jo', 'temporary-password');
    expect((await change(jo, 'temporary-password', 'a-password-of-my-own')).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const changed = await listAudit(app.db, { action: 'session.passwordChanged' });
    expect(changed[0]!.summary).toBe('Jo set their own password');
    expect(changed[0]!.detail).toMatchObject({ wasTemporary: true });
  });

  it('needs a session at all', async () => {
    const nobody = await post(app.base, '/api/auth/password', {
      currentPassword: 'another-long-password',
      newPassword: 'a-password-of-my-own',
    });
    expect(nobody.status).toBe(401);
    expect(await signsIn('sam', 'another-long-password')).toBe(200);
  });
});

describe('the first way in', () => {
  it('creates the administrator from the environment, and resets it when set again', async () => {
    const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(db);

    expect(await bootstrapAdmin(db, { username: 'dale', password: 'a-good-long-password' })).toContain('created');
    const users = await listUsers(db);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ username: 'dale', role: 'admin' });

    // Setting it again is the way back in when the only administrator is locked
    // out - it resets that password rather than failing or making a second one.
    expect(await bootstrapAdmin(db, { username: 'dale', password: 'a-different-password' })).toContain('reset');
    expect(await listUsers(db)).toHaveLength(1);
  });

  // On a deployment the variables are always set, so every restart arrives
  // here with the same values. That has to change nothing: resetting on every
  // boot signed the administrator out with each deploy, and quietly undid a
  // password they had changed in the app.
  it('leaves the account alone when the same credentials arrive again', async () => {
    const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(db);
    const env = { username: 'dale', password: 'a-good-long-password' };
    await bootstrapAdmin(db, env);

    const [dale] = await listUsers(db);
    const session = await startSession(db, dale!.id);
    await setPassword(db, dale!.id, 'one-chosen-in-the-app');
    const kept = await startSession(db, dale!.id);

    expect(await bootstrapAdmin(db, env)).toBeNull();
    // Still signed in, and still on the password chosen in the app.
    expect(await userForSession(db, kept.token)).toMatchObject({ username: 'dale' });
    expect((await signInDirect(db, 'dale', 'one-chosen-in-the-app')).ok).toBe(true);
    expect(session.token).not.toBe(kept.token);

    // A new value in the environment is still the way back in.
    expect(await bootstrapAdmin(db, { ...env, password: 'locked-out-so-reset' })).toContain('reset');
    expect((await signInDirect(db, 'dale', 'locked-out-so-reset')).ok).toBe(true);
    expect(await userForSession(db, kept.token)).toBeUndefined();
  });

  // An installation from before the applied credentials were remembered.
  it('does not sign anybody out the first time it runs with nothing remembered', async () => {
    const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(db);
    const dale = await createUser(db, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
    const session = await startSession(db, dale.id);

    expect(await bootstrapAdmin(db, { username: 'dale', password: 'a-good-long-password' })).toBeNull();
    expect(await userForSession(db, session.token)).toMatchObject({ username: 'dale' });
  });

  it('does nothing at all when it is not configured', async () => {
    const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(db);
    expect(await bootstrapAdmin(db, {})).toBeNull();
    expect(await listUsers(db)).toHaveLength(0);
  });

  it('refuses a bootstrap password that is too weak, rather than starting with it', async () => {
    const db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(db);
    await expect(bootstrapAdmin(db, { username: 'dale', password: 'admin' })).rejects.toThrow(/10 characters/);
  });
});
