import type { D1Database } from "../shared/d1.js";

export interface SiteEnv {
  DB: D1Database;
  /** Shared with the content Worker. 32+ random characters. Never change it: stored passwords depend on it. */
  AUTH_SECRET: string;
  /** Origin of the content Worker, e.g. https://ourspace-content.example.workers.dev */
  CONTENT_ORIGIN: string;
  /** Optional one-time invite that creates the first (admin) account while there are no users. */
  BOOTSTRAP_INVITE?: string;
}
