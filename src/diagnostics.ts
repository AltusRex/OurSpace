/** Friendly messages shown to the person editing their profile. */
export interface Diagnostic {
  level: "error" | "warning";
  /** Where it came from, e.g. "profile CSS" or "box #music". */
  source: string;
  message: string;
  line?: number;
}

export class Diagnostics {
  readonly items: Diagnostic[] = [];
  private seen = new Set<string>();

  private add(level: Diagnostic["level"], source: string, message: string, line?: number) {
    const key = `${level}|${source}|${line ?? ""}|${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.items.push(line === undefined ? { level, source, message } : { level, source, message, line });
  }
  error(source: string, message: string, line?: number) {
    this.add("error", source, message, line);
  }
  warn(source: string, message: string, line?: number) {
    this.add("warning", source, message, line);
  }
  get hasErrors(): boolean {
    return this.items.some((d) => d.level === "error");
  }
}
