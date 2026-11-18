import type { Response, Router } from 'express';
import { asyncRouter } from '../http.js';
import { z } from 'zod';
import { addressOf, record } from '../services/auditService.js';
import type { Db } from '../db/index.js';
import { env } from '../config/env.js';
import { requireSignedIn } from '../auth/middleware.js';
import {
  SESSION_COOKIE,
  endSession,
  setPassword,
  signIn,
  startSession,
  type User,
} from '../services/userService.js';
import { verifyPassword } from '../auth/passwords.js';

const credentials = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(400) });
const change = z.object({ currentPassword: z.string().min(1).max(400), newPassword: z.string().min(1).max(400) });

function publicUser(user: User) {
  return {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    mustChange: user.mustChange,
  };
}

export function authRoutes(db: Db): Router {
  const router = asyncRouter();

  function setCookie(res: Response, token: string, expiresAt: Date): void {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.cookieSecure,
      expires: expiresAt,
      path: '/',
    });
  }

  router.post('/login', async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a username and password.' });
      return;
    }
    const result = await signIn(db, parsed.data.username, parsed.data.password, req.ip);
    if (!result.ok) {
      // Recorded whatever the reason, because a run of these is the thing an
      // administrator most wants to see. The password itself never goes near it.
      void record(db, {
        username: parsed.data.username,
        action: 'session.refused',
        summary: `Sign-in refused for ${parsed.data.username}`,
        detail: { reason: result.reason },
        ip: addressOf(req),
      });
      if (result.reason === 'throttled') {
        res.status(429).json({
          error: `Too many attempts. Try again in ${Math.ceil((result.retryInSeconds ?? 60) / 60)} minute(s).`,
        });
        return;
      }
      if (result.reason === 'disabled') {
        res.status(403).json({ error: 'That account has been switched off. Ask an administrator.' });
        return;
      }
      // The same answer whether the username or the password was wrong.
      res.status(401).json({ error: 'That username and password do not match.' });
      return;
    }

    const session = await startSession(db, result.user.id, req.get('user-agent') ?? undefined);
    setCookie(res, session.token, session.expiresAt);
    void record(db, {
      userId: result.user.id,
      username: result.user.username,
      action: 'session.signedIn',
      summary: `${result.user.displayName} signed in`,
      ip: addressOf(req),
    });
    res.json({ user: publicUser(result.user) });
  });

  router.post('/logout', async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) await endSession(db, token);
    if (req.user) {
      void record(db, {
        userId: req.user.id,
        username: req.user.username,
        action: 'session.signedOut',
        summary: `${req.user.displayName} signed out`,
        ip: addressOf(req),
      });
    }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', (req, res) => {
    if (!req.user) {
      res.status(401).json({ error: 'Not signed in.' });
      return;
    }
    res.json({ user: publicUser(req.user) });
  });

  router.post('/password', requireSignedIn, async (req, res) => {
    const parsed = change.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter your current password and the new one.' });
      return;
    }
    const stored = await db.get<{ password_hash: string }>('SELECT password_hash FROM app_user WHERE id = ?', [
      req.user!.id,
    ]);
    if (!stored || !(await verifyPassword(parsed.data.currentPassword, stored.password_hash))) {
      res.status(401).json({ error: 'That is not your current password.' });
      return;
    }
    try {
      await setPassword(db, req.user!.id, parsed.data.newPassword);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    // Changing a password ends every session, so this one is replaced.
    const session = await startSession(db, req.user!.id, req.get('user-agent') ?? undefined);
    setCookie(res, session.token, session.expiresAt);
    void record(db, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'session.passwordChanged',
      summary: `${req.user!.displayName} set their own password`,
      detail: { wasTemporary: req.user!.mustChange === true },
      ip: addressOf(req),
    });
    res.json({ user: publicUser({ ...req.user!, mustChange: false }) });
  });

  return router;
}
