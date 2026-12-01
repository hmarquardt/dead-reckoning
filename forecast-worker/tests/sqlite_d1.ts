/**
 * Real SQLite-backed D1Database adapter using Node's built-in node:sqlite (DatabaseSync)
 * for faithful offline forecast-worker unit & integration tests.
 */

import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

class SqlitePreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: SQLInputValue[];

  constructor(db: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): SqlitePreparedStatement {
    const converted: SQLInputValue[] = values.map((v) => {
      if (v === undefined || v === null) return null;
      if (v instanceof Uint8Array) return v;
      if (typeof v === "string" || typeof v === "number" || typeof v === "bigint") {
        return v;
      }
      if (typeof v === "boolean") return v ? 1 : 0;
      throw new TypeError(`Unsupported D1 bind value: ${typeof v}`);
    });
    return new SqlitePreparedStatement(this.db, this.sql, converted);
  }

  _execSync(): {
    results: Record<string, unknown>[];
    changes: number;
    lastRowId: number | bigint;
  } {
    const stmt = this.db.prepare(this.sql);
    const trimmed = this.sql.trimStart().toUpperCase();
    const returnsRows =
      trimmed.startsWith("SELECT") ||
      trimmed.startsWith("WITH") ||
      trimmed.startsWith("PRAGMA") ||
      /\bRETURNING\b/i.test(this.sql);
    if (returnsRows) {
      const rows = (stmt.all(...this.params) as Record<string, unknown>[]).map((r) => ({ ...r }));
      return { results: rows, changes: rows.length, lastRowId: 0 };
    }
    const info = stmt.run(...this.params);
    return {
      results: [],
      changes: Number(info.changes),
      lastRowId: info.lastInsertRowid,
    };
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const { results } = this._execSync();
    if (results.length === 0) return null;
    if (colName !== undefined) {
      return (results[0][colName] ?? null) as T | null;
    }
    return results[0] as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{
    results: T[];
    success: boolean;
    meta: { changes: number };
  }> {
    const { results, changes } = this._execSync();
    return { results: results as T[], success: true, meta: { changes } };
  }

  async run(): Promise<{
    results: unknown[];
    success: boolean;
    meta: { changes: number; last_row_id: number };
  }> {
    const { results, changes, lastRowId } = this._execSync();
    return {
      results,
      success: true,
      meta: { changes, last_row_id: Number(lastRowId) },
    };
  }
}

export class SqliteD1Adapter {
  readonly raw: DatabaseSync;

  constructor(schemaPaths: string | string[]) {
    this.raw = new DatabaseSync(":memory:");
    const paths = Array.isArray(schemaPaths) ? schemaPaths : [schemaPaths];
    for (const p of paths) {
      const sql = readFileSync(p, "utf-8");
      this.raw.exec(sql);
    }
  }

  prepare(query: string): SqlitePreparedStatement {
    return new SqlitePreparedStatement(this.raw, query);
  }

  async batch(statements: SqlitePreparedStatement[]): Promise<unknown[]> {
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = [];
      for (const s of statements) {
        const { results, changes } = s._execSync();
        out.push({ results, success: true, meta: { changes } });
      }
      this.raw.exec("COMMIT");
      return out;
    } catch (err) {
      this.raw.exec("ROLLBACK");
      throw err;
    }
  }

  close(): void {
    this.raw.close();
  }
}

export function createTestD1(schemaPaths: string | string[]): {
  db: D1Database;
  adapter: SqliteD1Adapter;
} {
  const adapter = new SqliteD1Adapter(schemaPaths);
  return { db: adapter as unknown as D1Database, adapter };
}
