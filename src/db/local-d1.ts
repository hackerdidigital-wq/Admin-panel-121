import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { D1Database, D1PreparedStatement, D1Result } from '../worker/types.ts';

function sanitizeParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

class LocalD1PreparedStatement implements D1PreparedStatement {
  private readonly rawDb: DatabaseSync;
  private readonly query: string;
  private readonly params: SQLInputValue[];

  constructor(rawDb: DatabaseSync, query: string, params: SQLInputValue[] = []) {
    this.rawDb = rawDb;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new LocalD1PreparedStatement(
      this.rawDb,
      this.query,
      values.map((v) => sanitizeParam(v))
    );
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.rawDb.prepare(this.query);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName) {
      return (row[colName] ?? null) as T | null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const start = Date.now();
    const stmt = this.rawDb.prepare(this.query);
    const trimmed = this.query.trim().toLowerCase();
    const hasReturning = /\breturning\b/i.test(this.query);
    if (trimmed.startsWith('select') || trimmed.startsWith('pragma') || trimmed.startsWith('with') || hasReturning) {
      const results = stmt.all(...this.params) as T[];
      return {
        results,
        success: true,
        meta: {
          duration: Date.now() - start,
          changes: 0,
          last_row_id: 0,
        },
      };
    }
    const info = stmt.run(...this.params);
    return {
      results: [],
      success: true,
      meta: {
        duration: Date.now() - start,
        changes: Number(info.changes ?? 0),
        last_row_id: Number(info.lastInsertRowid ?? 0),
      },
    };
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.all<T>();
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.rawDb.prepare(this.query);
    const rows = stmt.all(...this.params) as Record<string, unknown>[];
    return rows.map((row) => Object.values(row) as unknown as T);
  }
}

export function createLocalD1Database(
  sqliteFilePath?: string,
  options: { skipMigrations?: boolean } = {}
): {
  d1: D1Database;
  raw: DatabaseSync;
} {
  const targetPath = sqliteFilePath || path.resolve(process.cwd(), '.data', 'aegis.sqlite');
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const rawDb = new DatabaseSync(targetPath);
  rawDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  if (!options.skipMigrations) {
    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    if (fs.existsSync(migrationsDir)) {
      const migrationFiles = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();

      const versionRow = rawDb.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
      let currentVersion = Number(versionRow?.user_version ?? 0);

      // Detect pre-existing databases migrated before user_version tracking
      if (currentVersion === 0) {
        const existingTables = new Set(
          (
            rawDb
              .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
              .all() as Array<{ name: string }>
          ).map((r) => r.name)
        );
        if (existingTables.has('users') && existingTables.has('connected_apps')) {
          const adCols = new Set(
            (rawDb.prepare('PRAGMA table_info(ad_configs)').all() as Array<{ name: string }>).map(
              (c) => c.name
            )
          );
          const apiCols = new Set(
            (rawDb.prepare('PRAGMA table_info(api_logs)').all() as Array<{ name: string }>).map(
              (c) => c.name
            )
          );
          const appCols = new Set(
            (rawDb.prepare('PRAGMA table_info(connected_apps)').all() as Array<{ name: string }>).map(
              (c) => c.name
            )
          );
          if (adCols.has('app_id') && adCols.has('ecpm_cents') && apiCols.has('app_id')) {
            const has0004 =
              appCols.has('package_name') &&
              existingTables.has('app_announcements') &&
              existingTables.has('app_remote_configs') &&
              existingTables.has('app_heartbeats');
            const has0005 = existingTables.has('app_products');
            currentVersion =
              has0004 && has0005
                ? Math.min(5, migrationFiles.length)
                : has0004
                  ? Math.min(4, migrationFiles.length)
                  : Math.min(3, migrationFiles.length);
            rawDb.exec(`PRAGMA user_version = ${currentVersion};`);
          }
        }
      }

      for (let i = 0; i < migrationFiles.length; i++) {
        const targetVersion = i + 1;
        if (currentVersion >= targetVersion) continue;
        const migrationSql = fs.readFileSync(path.join(migrationsDir, migrationFiles[i]), 'utf8');
        rawDb.exec(migrationSql);
        rawDb.exec(`PRAGMA user_version = ${targetVersion};`);
        currentVersion = targetVersion;
      }
    }
  }

  const d1: D1Database = {
    prepare(query: string) {
      return new LocalD1PreparedStatement(rawDb, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const out: D1Result<T>[] = [];
      for (const stmt of statements) {
        out.push(await stmt.all<T>());
      }
      return out;
    },
    async exec(query: string) {
      rawDb.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return { d1, raw: rawDb };
}

let cachedLocalD1: D1Database | null = null;

export function getLocalD1Database(): D1Database {
  if (!cachedLocalD1) {
    cachedLocalD1 = createLocalD1Database().d1;
  }
  return cachedLocalD1;
}
