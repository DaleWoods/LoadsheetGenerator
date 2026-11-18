/**
 * The two things Express 4 leaves to the application: what happens when an
 * async handler rejects, and what a failure looks like on the wire.
 *
 * Express 4 calls a handler and ignores what it returns. An `async` handler
 * that throws therefore rejects into nothing, and Node ends the process on an
 * unhandled rejection - so one dropped database connection, or one error from
 * the model, took the whole service down for everybody rather than failing the
 * one request. `asyncRouter` closes that: every handler registered on it has
 * its rejection handed to `next`, where `errorHandler` turns it into a JSON
 * answer the screen can show.
 */

import { Router, type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { describeModelFailure } from './integrations/modelFailure.js';

function forwarding(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const outcome: unknown = handler(req, res, next);
      if (outcome instanceof Promise) outcome.catch(next);
    } catch (error) {
      next(error);
    }
  };
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'use'] as const;

/**
 * A Router whose handlers may be async. Use this rather than `Router()` for
 * anything that awaits; the routes read exactly as they did.
 */
export function asyncRouter(): Router {
  const router = Router();
  for (const method of METHODS) {
    const register = router[method].bind(router) as (...args: unknown[]) => Router;
    (router as unknown as Record<string, unknown>)[method] = (...args: unknown[]): Router =>
      register(
        // Four-argument functions are error handlers and are identified by
        // their arity, so they are passed through untouched.
        ...args.map((arg) => (typeof arg === 'function' && arg.length <= 3 ? forwarding(arg as RequestHandler) : arg)),
      );
  }
  return router;
}

/** For middleware registered straight on the app. */
export function forwardErrors(handler: RequestHandler): RequestHandler {
  return forwarding(handler);
}

/** A path under /api that nothing answers. Said as JSON, not as the web page. */
export function noSuchEndpoint(_req: Request, res: Response): void {
  res.status(404).json({ error: 'There is nothing at that address.' });
}

/**
 * The last stop for anything that went wrong.
 *
 * The screen shows `error` to the person who was waiting, so it has to be a
 * sentence they can act on. What actually happened goes to the log, which on a
 * deployment is the only account of it there is.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.too.large') {
    res.status(413).json({ error: 'That is more than the app takes in one go. Split the rows across two load sheets.' });
    return;
  }
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: 'That request could not be read.' });
    return;
  }

  const model = describeModelFailure(error);
  if (model) {
    console.error(`${req.method} ${req.originalUrl}: the model call failed -`, model.log);
    res.status(model.status).json({ error: model.message });
    return;
  }

  console.error(`${req.method} ${req.originalUrl} failed:`, error);
  res.status(500).json({ error: 'Something went wrong on the server. It has been logged - try again in a moment.' });
};

/**
 * Headers every response carries.
 *
 * The app holds a session and writes scripts that reach production, so it
 * should not be frameable by another site, and a script that is not its own
 * should not run in it. The policy allows exactly what the built page uses:
 * its own script and stylesheet, and the inline `style` attributes React
 * writes.
 */
export function securityHeaders(secure: boolean): RequestHandler {
  const policy = [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return (_req, res, next) => {
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    // Only over HTTPS: sent over plain http locally it would pin a browser to
    // a scheme the local server does not serve.
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}
