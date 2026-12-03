/**
 * The slice of Cloudflare's D1 API the Workers use. Declared here instead of pulling in
 * @cloudflare/workers-types, so the server code type-checks alongside the Node-based tests.
 * test/server/d1.ts implements the same interface over node:sqlite.
 */
export interface D1Meta {
  changes: number;
  last_row_id: number;
}
export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  /** Runs the statements in one transaction: all of them apply, or none do. */
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);
