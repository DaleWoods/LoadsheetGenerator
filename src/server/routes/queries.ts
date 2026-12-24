/** The Queries tab: a description in, a checked FlexibleSearch query out. */

import type { Router } from 'express';
import { asyncRouter } from '../http.js';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { env } from '../config/env.js';
import { addressOf, record } from '../services/auditService.js';
import { flexResolveWithClaude } from '../integrations/flexResolver.js';
import { describeQuery, loadedTypesFrom, sheetFieldsFrom } from '../services/flexService.js';
import { loadLibrary } from '../services/libraryService.js';

const askSchema = z.object({ description: z.string().trim().min(3).max(4000) });

export function queryRoutes(db: Db): Router {
  const router = asyncRouter();

  router.get('/modes', (_req, res) => {
    res.json({ describe: env.anthropicApiKey !== undefined });
  });

  router.post('/describe', async (req, res) => {
    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Say what you need the query to return.' });
      return;
    }
    if (!env.anthropicApiKey) {
      res.status(503).json({ error: 'Writing a query from a description needs ANTHROPIC_API_KEY set on the server.' });
      return;
    }
    // Timed: when this is slow it is slow on a deployment, where the only
    // account of it is the server log. A failure is logged, and said to the
    // person waiting, by the error handler.
    const started = Date.now();
    // The load sheets are a second opinion on what a type's fields are: the
    // query library only knows the ones WOSG have queried.
    const { catalogue } = await loadLibrary(db);
    const result = await describeQuery(parsed.data.description, flexResolveWithClaude, undefined, {
      sheetFields: sheetFieldsFrom(catalogue),
      loaded: loadedTypesFrom(catalogue),
    });
    console.log(`query written in ${Date.now() - started}ms: ${result.name}`);
    if (req.user) {
      void record(db, {
        userId: req.user.id,
        username: req.user.username,
        action: 'query.written',
        summary: `${req.user.displayName} wrote a query: ${result.name}`,
        detail: {
          asked: parsed.data.description,
          kind: result.kind,
          query: result.query,
          findings: result.findings.map((finding) => `${finding.severity}: ${finding.message}`),
          tookMs: Date.now() - started,
        },
        ip: addressOf(req),
      });
    }
    res.json(result);
  });

  return router;
}
