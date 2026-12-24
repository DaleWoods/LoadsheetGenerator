import cookieParser from 'cookie-parser';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { getDb, type Db } from './db/index.js';
import { migrate } from './db/migrate.js';
import { seedLibrary } from './library/seedLibrary.js';
import { attachUser, requireUser } from './auth/middleware.js';
import { errorHandler, noSuchEndpoint, securityHeaders } from './http.js';
import { countTemplates } from './services/libraryService.js';
import { bootstrapAdmin, countUsers, purgeExpiredSessions } from './services/userService.js';
import { authRoutes } from './routes/auth.js';
import { libraryRoutes } from './routes/library.js';
import { auditRoutes } from './routes/audit.js';
import { queryRoutes } from './routes/queries.js';
import { sheetRoutes } from './routes/sheets.js';
import { userRoutes } from './routes/users.js';
import type { Resolver } from './integrations/anthropic.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * `db` and `resolver` are injectable so tests can drive the real routes against
 * an in-memory database, and without calling the model.
 */
export async function createApp(injected?: Db, resolver?: Resolver): Promise<express.Express> {
  const db = injected ?? (await getDb());
  await migrate(db);
  await purgeExpiredSessions(db);

  // An empty library makes the app useless, so a fresh installation seeds
  // itself from the supplied extraction on first boot. It is additive, so a
  // library that has been edited since is left alone.
  if ((await countTemplates(db)) === 0) {
    const result = await seedLibrary(db);
    console.log(`seeded the load sheet library: ${result.added} templates`);
  }

  const bootstrapped = await bootstrapAdmin(db, env.bootstrapAdmin);
  if (bootstrapped) console.log(bootstrapped);
  if ((await countUsers(db)) === 0) {
    console.warn(
      'there are no accounts, so nobody can sign in. Set BOOTSTRAP_ADMIN_USERNAME and BOOTSTRAP_ADMIN_PASSWORD and restart.',
    );
  }

  const app = express();
  app.disable('x-powered-by');
  // Render terminates TLS in front of the service; without this, req.ip is the
  // proxy for every request and the login rate limit would count everyone as
  // one person.
  app.set('trust proxy', 1);
  app.use(securityHeaders(env.cookieSecure));

  // Says which commit is running, where the host tells the service that. A
  // change that touches only the server leaves the page's files as they were,
  // so there was otherwise nothing to see from outside that it had gone live.
  const commit = process.env.RENDER_GIT_COMMIT?.slice(0, 7);
  app.get('/healthz', (_req, res) => res.json({ ok: true, ...(commit ? { commit } : {}) }));

  /*
   * The built page, before anything that reads the session: a stylesheet does
   * not need to know who is asking, and looking the session up for every asset
   * was a database round trip per file. Vite names each asset after its
   * contents, so those can be kept for good; the page that points at them is
   * never cached, or a deploy would leave browsers asking for files that have
   * gone.
   */
  const web = path.join(here, '..', '..', 'dist-web');
  const hasWeb = fs.existsSync(web);
  if (hasWeb) {
    app.use(
      express.static(web, {
        index: false,
        setHeaders(res, file) {
          const hashed = file.includes(`${path.sep}assets${path.sep}`);
          res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
      }),
    );
  }

  // Signing in takes two short strings. The large limit below is for pasted
  // rows, and is only on offer to somebody who has already signed in.
  app.use('/api/auth', express.json({ limit: '20kb' }));
  app.use('/api', cookieParser(), attachUser(db));
  app.use('/api/auth', authRoutes(db));

  // Everything else behind /api needs a session. Applied to the whole surface
  // rather than route by route, so a route added later is protected by default.
  app.use('/api', requireUser, express.json({ limit: '25mb' }));
  app.use('/api/library', libraryRoutes(db));
  app.use('/api/sheets', sheetRoutes(db, resolver));
  app.use('/api/queries', queryRoutes(db));
  app.use('/api/audit', auditRoutes(db));
  app.use('/api/users', userRoutes(db));
  app.use('/api', noSuchEndpoint);

  if (hasWeb) {
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(web, 'index.html'));
    });
  }

  app.use(errorHandler);

  return app;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const db = await getDb();
  const app = await createApp(db);
  const server = app.listen(env.port, () => console.log(`load sheet generator listening on ${env.port}`));

  // Sessions used to be cleared only on boot, so a service that stayed up kept
  // every expired one. Unref'd, so it never holds the process open.
  setInterval(() => void purgeExpiredSessions(db).catch((error) => console.error('session purge failed', error)), 6 * 60 * 60 * 1000).unref();

  // A deploy stops the old instance with SIGTERM. Finishing what is in flight
  // first means a download that started before the deploy still arrives.
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
