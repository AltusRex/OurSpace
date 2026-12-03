/** An in-memory D1 for tests, built on node:sqlite and loaded with the real migrations. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { D1Database, D1PreparedStatement, D1Result } from "../../server/shared/d1.js";

class Statement implements D1PreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}
  bind(...values: unknown[]): D1PreparedStatement {
    for (const v of values) if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined is not a supported bind value");
    return new Statement(this.db, this.sql, values);
  }
  private args(): SQLInputValue[] {
    return this.params.map((v) => (typeof v === "boolean" ? Number(v) : v)) as SQLInputValue[];
  }
  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.args()) as T | undefined) ?? null;
  }
  async all<T>(): Promise<D1Result<T>> {
    const results = this.db.prepare(this.sql).all(...this.args()) as T[];
    return { results, success: true, meta: { changes: 0, last_row_id: 0 } };
  }
  runSync(): D1Result {
    const r = this.db.prepare(this.sql).run(...this.args());
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async run(): Promise<D1Result> {
    return this.runSync();
  }
}

export function createTestD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dir = join(import.meta.dirname, "../../migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  return {
    raw: db,
    prepare: (sql) => new Statement(db, sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => (s as Statement).runSync());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}
