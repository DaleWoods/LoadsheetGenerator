import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';

export type Dialect = 'postgres' | 'sqlite';
export type Param = string | number | null;

/**
 * Dialect-agnostic data access.
 *
 * PostgreSQL in production (Render), SQLite for local work and tests so the app
 * runs with no database server. All SQL here is written to be valid on both:
 * `?` placeholders (rewritten for pg), TEXT for ids and timestamps, INTEGER 0/1
 * for booleans.
 */
export interface Db {
  readonly dialect: Dialect;
  all<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: Param[]): Promise<T | undefined>;
  run(sql: string, params?: Param[]): Promise<void>;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function toPgSql(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

class SqliteDb implements Db {
  readonly dialect: Dialect = 'sqlite';
  // better-sqlite3 is synchronous; the async surface keeps callers dialect-agnostic.
  constructor(
    private readonly handle: any,
    private readonly inTx = false,
  ) {}

  async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
    return this.handle.prepare(sql).all(...params) as T[];
  }
  async get<T>(sql: string, params: Param[] = []): Promise<T | undefined> {
    return this.handle.prepare(sql).get(...params) as T | undefined;
  }
  async run(sql: string, params: Param[] = []): Promise<void> {
    this.handle.prepare(sql).run(...params);
  }
  async exec(sql: string): Promise<void> {
    this.handle.exec(sql);
  }
  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    if (this.inTx) return fn(this);
    this.handle.exec('BEGIN');
    try {
      const result = await fn(new SqliteDb(this.handle, true));
      this.handle.exec('COMMIT');
      return result;
    } catch (err) {
      this.handle.exec('ROLLBACK');
      throw err;
    }
  }
  async close(): Promise<void> {
    if (!this.inTx) this.handle.close();
  }
}

class PostgresDb implements Db {
  readonly dialect: Dialect = 'postgres';
  constructor(
    private readonly client: any,
    private readonly isPool: boolean,
  ) {}

  async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
    const res = await this.client.query(toPgSql(sql), params);
    return res.rows as T[];
  }
  async get<T>(sql: string, params: Param[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }
  async run(sql: string, params: Param[] = []): Promise<void> {
    await this.client.query(toPgSql(sql), params);
  }
  async exec(sql: string): Promise<void> {
    await this.client.query(sql);
  }
  async tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
    if (!this.isPool) return fn(this);
    const conn = await this.client.connect();
    try {
      await conn.query('BEGIN');
      const result = await fn(new PostgresDb(conn, false));
      await conn.query('COMMIT');
      return result;
    } catch (err) {
      await conn.query('ROLLBACK');
      throw err;
    } finally {
      conn.release();
    }
  }
  async close(): Promise<void> {
    if (this.isPool) await this.client.end();
  }
}

export async function createDb(options?: { driver?: Dialect; sqliteFile?: string; url?: string }): Promise<Db> {
  const driver = options?.driver ?? env.db.driver;

  if (driver === 'postgres') {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({
      connectionString: options?.url ?? env.db.url,
      ssl: env.db.ssl ? { rejectUnauthorized: false } : undefined,
      max: 10,
    });
    // An idle connection that the database closes - a restart, a maintenance
    // window - is reported as an 'error' event on the pool, and an 'error'
    // event with no listener is thrown. The pool replaces the connection by
    // itself; all this has to do is not let that end the process.
    pool.on('error', (error: Error) => console.error('database connection dropped:', error.message));
    return new PostgresDb(pool, true);
  }

  const file = options?.sqliteFile ?? env.db.sqliteFile;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const { default: Database } = await import('better-sqlite3');
  const handle = new Database(file);
  handle.pragma('journal_mode = WAL');
  handle.pragma('foreign_keys = ON');
  return new SqliteDb(handle);
}

let singleton: Db | null = null;

export async function getDb(): Promise<Db> {
  if (!singleton) singleton = await createDb();
  return singleton;
}

export async function closeDb(): Promise<void> {
  if (singleton) {
    await singleton.close();
    singleton = null;
  }
}
