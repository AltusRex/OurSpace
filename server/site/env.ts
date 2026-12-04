import type { D1Database } from "../shared/d1.js";
import type { R2Bucket } from "../shared/r2.js";

export interface SiteEnv {
  DB: D1Database;
  /** Shared with the content Worker. 32+ random characters. Never change it: stored passwords depend on it. */
  AUTH_SECRET: string;
  /** Origin of the content Worker, e.g. https://ourspace-content.example.workers.dev */
  CONTENT_ORIGIN: string;
  /** Optional one-time invite that creates the first (admin) account while there are no users. */
  BOOTSTRAP_INVITE?: string;
  /** Optional repository-scoped Issues write token for immediate feedback delivery. */
  GITHUB_FEEDBACK_TOKEN?: string;
  /** Static files built by scripts/build-editor.mjs (the editor bundle). */
  ASSETS?: { fetch(req: Request): Promise<Response> };
  /** The ourspace-photos R2 bucket. Missing until R2 is on for the account; photo uploads say so. */
  PHOTOS?: R2Bucket;
  /** Tests only: stands in for the network when saving checks links and files. */
  FETCH?: (url: string, init: RequestInit) => Promise<Response>;
}
