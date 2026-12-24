import type { Response, Router } from 'express';
import { asyncRouter } from '../http.js';
import { z } from 'zod';
import { addressOf, record } from '../services/auditService.js';
import type { Db } from '../db/index.js';
import { env } from '../config/env.js';
import { requireSignedIn } from '../auth/middleware.js';
import {
  SESSION_COOKIE,
  changeOwnPassword,
  endSession,
  signIn,
  startSession,
  type User,
} from '../services/userService.js';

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
    const user = req.user!;
    const result = await changeOwnPassword(db, user, parsed.data.currentPassword, parsed.data.newPassword, req.ip);
    if (!result.ok) {
      if (result.reason === 'throttled' || result.reason === 'wrongCurrent') {
        // A run of these from one session is somebody guessing at a password
        // from a seat that is already signed in, which an administrator wants
        // to see as much as a run of refused sign-ins.
        void record(db, {
          userId: user.id,
          username: user.username,
          action: 'session.passwordRefused',
          summary: `A password change was refused for ${user.displayName}`,
          detail: { reason: result.reason },
          ip: addressOf(req),
        });
      }
      if (result.reason === 'throttled') {
        res.status(429).json({
          error: `Too many attempts. Try again in ${Math.ceil(result.retryInSeconds / 60)} minute(s).`,
        });
        return;
      }
      // Never a 401 from here on. To the page a 401 means the session itself
      // has gone: it goes back to ask who is signed in and redraws around the
      // answer, which is not what a mistyped password should set off.
      res.status(400).json({
        error:
          result.reason === 'wrongCurrent'
            ? 'That is not your current password.'
            : result.reason === 'unchanged'
              ? 'That is the password you already have. Choose a different one.'
              : result.problem,
      });
      return;
    }
    // Changing a password ends every session, so this one is replaced.
    const session = await startSession(db, user.id, req.get('user-agent') ?? undefined);
    setCookie(res, session.token, session.expiresAt);
    void record(db, {
      userId: user.id,
      username: user.username,
      action: 'session.passwordChanged',
      // Two different events under one action: replacing a password somebody
      // else chose is the end of being let in, and changing your own is not.
      summary: user.mustChange
        ? `${user.displayName} set their own password`
        : `${user.displayName} changed their password`,
      detail: { wasTemporary: user.mustChange === true },
      ip: addressOf(req),
    });
    res.json({ user: publicUser({ ...user, mustChange: false }) });
  });

  return router;
}
