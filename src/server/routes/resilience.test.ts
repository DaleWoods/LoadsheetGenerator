/**
 * What happens when something goes wrong, rather than when it goes right.
 *
 * Express 4 does not look at what an async handler returns, so a handler that
 * throws rejects into nothing - and Node ends the process on an unhandled
 * rejection. One error from the model, or one dropped database connection,
 * used to take the service down for everybody rather than failing the one
 * request. These hold the server to failing the request, saying so in a
 * sentence the screen can show, and still being there afterwards.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from '../index.js';
import { createDb, type Db } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { seedLibrary } from '../library/seedLibrary.js';
import { createUser } from '../services/userService.js';
import { describeModelFailure, ModelAnswerError } from '../integrations/modelFailure.js';
import { specificationFrom } from '../integrations/client.js';
import type { Resolver } from '../integrations/anthropic.js';

let base: string;
let cookie: string;
let db: Db;
let failWith: unknown = new Error('the model fell over');

const resolver: Resolver = async () => {
  throw failWith;
};

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeAll(async () => {
  db = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
  await migrate(db);
  await seedLibrary(db);
  await createUser(db, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
  const app = await createApp(db, resolver);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const signIn = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'dale', password: 'a-good-long-password' }),
  });
  cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('a handler that throws', () => {
  it('fails the one request, as JSON, and the server is still there', async () => {
    failWith = new Error('the model fell over');
    const failed = await post('/api/sheets/describe', { description: 'set a flag on some products' });
    expect(failed.status).toBe(500);
    const body = (await failed.json()) as { error: string };
    expect(body.error).toMatch(/went wrong on the server/);
    // Nothing about what actually happened reaches the browser.
    expect(body.error).not.toMatch(/fell over/);

    const after = await fetch(`${base}/api/library/item-types`, { headers: { cookie } });
    expect(after.status).toBe(200);
  });

  it('says what an answer the app cannot read was, rather than a bare failure', async () => {
    failWith = new ModelAnswerError('That load sheet came out longer than the app allows for in one answer.');
    const failed = await post('/api/sheets/describe', { description: 'set a flag on some products' });
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as { error: string }).error).toMatch(/longer than the app allows/);
  });

  it('survives a database that has gone away mid-request', async () => {
    const broken = await createDb({ driver: 'sqlite', sqliteFile: ':memory:' });
    await migrate(broken);
    await createUser(broken, { username: 'dale', password: 'a-good-long-password', role: 'admin' });
    const app = await createApp(broken);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const signIn = await fetch(`${address}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dale', password: 'a-good-long-password' }),
    });
    const session = signIn.headers.get('set-cookie')!.split(';')[0]!;

    await broken.close();
    // The session lookup itself now throws, in middleware, before any route.
    const response = await fetch(`${address}/api/library/item-types`, { headers: { cookie: session } });
    expect(response.status).toBe(500);
    expect(((await response.json()) as { error: string }).error).toMatch(/went wrong on the server/);
    expect((await fetch(`${address}/healthz`)).status).toBe(200);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe('requests the server cannot read', () => {
  it('answers a path nothing serves with JSON, not the web page', async () => {
    const response = await fetch(`${base}/api/nothing-here`, { headers: { cookie } });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toMatch(/json/);
  });

  it('answers a body that is not JSON with a sentence, not a stack trace', async () => {
    const response = await post('/api/sheets/preview', '{ not json');
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe('That request could not be read.');
  });

  // The large limit is for pasted rows; it is not on offer before signing in.
  it('does not read a large body from somebody who has not signed in', async () => {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dale', password: 'x'.repeat(200_000) }),
    });
    expect(response.status).toBe(413);
  });
});

describe('what every response carries', () => {
  it('cannot be framed by another site, and runs only its own script', async () => {
    const response = await fetch(`${base}/healthz`);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(response.headers.get('x-powered-by')).toBeNull();
  });
});

describe('what a failed model call is said as', () => {
  const headers = new Headers();

  it('tells a refused key apart from a busy service, because the next move differs', () => {
    const key = describeModelFailure(new Anthropic.AuthenticationError(401, undefined, 'invalid x-api-key', headers));
    expect(key?.message).toMatch(/ANTHROPIC_API_KEY/);

    const busy = describeModelFailure(new Anthropic.RateLimitError(429, undefined, 'slow down', headers));
    expect(busy?.status).toBe(503);
    expect(busy?.message).toMatch(/minute/);

    const slow = describeModelFailure(new Anthropic.APIConnectionTimeoutError());
    expect(slow?.status).toBe(504);
  });

  it('leaves anything that is not a model failure to the general handler', () => {
    expect(describeModelFailure(new Error('a bug'))).toBeNull();
  });

  it('says an answer cut off at the ceiling was too long, not unreadable', () => {
    expect(() => specificationFrom({ parsed_output: null, stop_reason: 'max_tokens' }, 'query')).toThrow(/longer than/);
    expect(() => specificationFrom({ parsed_output: null, stop_reason: 'refusal' }, 'query')).toThrow(/declined/);
    expect(specificationFrom({ parsed_output: { ok: true }, stop_reason: 'end_turn' }, 'query')).toEqual({ ok: true });
  });
});
