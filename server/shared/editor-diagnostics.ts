/** Deliberately finite vocabulary; never send exception messages, raw stacks or user content. */
export const STAGES = ["uncaught", "rejection", "preview", "load", "save-http", "save-network", "script-preview", "draft-storage", "ux-editor-start", "ux-editor-ready", "ux-editor-failed", "ux-save-start", "ux-save-success", "ux-save-failed", "ux-save-retry", "ux-save-warnings", "ux-import-start", "ux-import-valid", "ux-import-invalid", "ux-import-applied", "ux-draft-offered", "ux-draft-restored", "ux-mode-design", "ux-mode-code", "ux-html-open", "ux-html-edit-start", "ux-html-edit-applied", "ux-html-edit-blocked", "ux-html-component-saved", "ux-html-component-inserted", "ux-html-reorder", "ux-template-picked"] as const;
export const KINDS = ["Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "DOMException", "unknown"] as const;
export type DiagnosticStage = typeof STAGES[number];
export const SERVER_STAGES = ["server-editor-load", "server-profile-api", "server-saved-boxes", "server-other"] as const;
export type ServerDiagnosticStage = typeof SERVER_STAGES[number];
export type DiagnosticKind = typeof KINDS[number];
export interface EditorDiagnostic {
  build: string;
  stage: DiagnosticStage;
  kind: DiagnosticKind;
  line: number;
  col: number;
  status: number;
  duration: number;
}
export function diagnosticKind(error: unknown): DiagnosticKind {
  const name = error instanceof Error ? error.name : "unknown";
  return KINDS.includes(name as DiagnosticKind) ? name as DiagnosticKind : "unknown";
}
/** The only stack information retained is a numeric location in our own editor bundle. */
export function editorPosition(stack: string, origin: string): { line: number; col: number } {
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[(@\\s])${escaped}/static/editor\\.js(?:\\?[^:#\\s)]*)?:(\\d{1,7}):(\\d{1,7})(?:\\)|\\s|$)`, "m").exec(stack);
  const line = Number(match?.[1] ?? 0), col = Number(match?.[2] ?? 0);
  return line <= 2_000_000 && col <= 2_000_000 ? { line, col } : { line: 0, col: 0 };
}
export function validateDiagnostic(value: unknown): EditorDiagnostic | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== 7 || !["build", "stage", "kind", "line", "col", "status", "duration"].every(k => Object.hasOwn(v, k))) return null;
  if (typeof v.build !== "string" || !/^(?:[a-f0-9]{40}|unknown)$/.test(v.build)) return null;
  if (!STAGES.includes(v.stage as DiagnosticStage) || !KINDS.includes(v.kind as DiagnosticKind)) return null;
  const position = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 2_000_000;
  if (!position(v.line) || !position(v.col) || !Number.isInteger(v.status) || !(v.status === 0 || (Number(v.status) >= 400 && Number(v.status) <= 599))) return null;
  if (!Number.isInteger(v.duration) || Number(v.duration) < 0 || Number(v.duration) > 4) return null;
  if (String(v.stage).startsWith("ux-") ? v.kind !== "unknown" || v.line !== 0 || v.col !== 0 || v.status !== 0 : v.duration !== 0) return null;
  return v as unknown as EditorDiagnostic;
}
