import { diagnosticKind, editorPosition, type DiagnosticStage, type EditorDiagnostic } from "../../shared/editor-diagnostics.js";

declare const __OURSPACE_BUILD__: string;
const seen = new Set<string>();
const MAX_REPORTS = 10;
let uxReports = 0;

export function reportDiagnostic(stage: DiagnosticStage, error?: unknown, status = 0, position?: { line: number; col: number }): void {
  try {
    const data: EditorDiagnostic = {
      build: __OURSPACE_BUILD__, stage, kind: diagnosticKind(error), status, duration: 0,
      ...(position ?? editorPosition(error instanceof Error ? error.stack ?? "" : "", location.origin)),
    };
    const body = JSON.stringify(data);
    if (seen.size >= MAX_REPORTS || seen.has(body)) return;
    seen.add(body);
    // Best effort only: never throw, queue user data, or interfere with the editor.
    send(body);
  } catch { /* A diagnostic must not cause another failure. */ }
}

function send(body: string): void {
  void fetch("/api/editor-diagnostics", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}

export function reportUX(stage: Extract<DiagnosticStage, `ux-${string}`>, elapsed?: number): void {
  try {
    if (uxReports++ >= 100) return;
    const duration = elapsed === undefined ? 0 : elapsed < 500 ? 1 : elapsed < 2000 ? 2 : elapsed < 5000 ? 3 : 4;
    send(JSON.stringify({ build: __OURSPACE_BUILD__, stage, kind: "unknown", line: 0, col: 0, status: 0, duration } satisfies EditorDiagnostic));
  } catch { /* Never interfere with editing. */ }
}

if (typeof window !== "undefined") {
  window.addEventListener("error", e => {
    if (!(e instanceof ErrorEvent)) return;
    const position = editorPosition(`${e.filename}:${e.lineno}:${e.colno}`, location.origin);
    if (position.line) reportDiagnostic("uncaught", e.error, 0, position);
  });
  window.addEventListener("unhandledrejection", e => reportDiagnostic("rejection", e.reason));
}
