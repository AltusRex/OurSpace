import { beforeAll, describe, expect, it } from "vitest";
import { compileLayout } from "../src/compile.js";
import { renderProfileDocument } from "../src/render.js";
import { DEFAULT_SCRIPT_LIMITS } from "../src/script/limits.js";
import { forPreview, hooks, MEDIA, sampleData } from "../playground/offline.js";
import { PRESETS } from "../playground/presets.js";

// The build defines these; the test stands in a tiny runtime.
const RUNTIME = "window.__ran=1";
const HASH = "sha256-test";
beforeAll(() => Object.assign(globalThis, { __LUA_RUNTIME__: RUNTIME, __LUA_RUNTIME_HASH__: HASH }));

async function scripted(script: string) {
  const { inlineRuntime, RUNTIME_URL } = await import("../builder/runner.js");
  const layout = { ...structuredClone(PRESETS.free.layout), script };
  const compiled = await compileLayout(layout, { hooks, mediaOrigin: MEDIA, outbound: (u) => u });
  const doc = renderProfileDocument(compiled, sampleData(), { mediaOrigin: MEDIA, script: { runtimeUrl: RUNTIME_URL, limits: DEFAULT_SCRIPT_LIMITS } });
  return inlineRuntime(forPreview(doc));
}

const csp = (doc: string) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(doc)?.[1] ?? "";

describe("Profile Builder script runner", () => {
  it("puts the runtime inline at the end of the body, allowed only by its hash", async () => {
    const doc = await scripted('print("hi")');
    expect(doc).not.toContain("runtime.invalid");
    expect(doc).toContain(`<script>${RUNTIME}</script></body>`);
    const policy = csp(doc);
    expect(policy).toContain(`script-src '${HASH}'`);
    expect(policy).toContain("worker-src blob:");
    expect(policy).toContain("default-src 'none'");
    expect(policy.match(/script-src/g)).toHaveLength(1);
    expect(policy).not.toMatch(/script-src[^;]*unsafe/);
  });

  it("leaves the only <script> as the runtime, even when the profile's HTML tries to add one", async () => {
    const { inlineRuntime, RUNTIME_URL } = await import("../builder/runner.js");
    const layout = structuredClone(PRESETS.free.layout);
    layout.script = 'print("hi")';
    layout.containers.push({ id: "evil", type: "box", props: { html: `<script>alert(1)</script><img src=x onerror=alert(1)><p>ok</p>` } } as never);
    const compiled = await compileLayout(layout, { hooks, mediaOrigin: MEDIA, outbound: (u) => u });
    const doc = inlineRuntime(forPreview(renderProfileDocument(compiled, sampleData(), { mediaOrigin: MEDIA, script: { runtimeUrl: RUNTIME_URL, limits: DEFAULT_SCRIPT_LIMITS } })));
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).not.toContain("alert(1)");
    expect(doc).not.toContain("onerror");
  });

  it("changes nothing for a profile without scripts", async () => {
    const { inlineRuntime } = await import("../builder/runner.js");
    const compiled = await compileLayout(structuredClone(PRESETS.free.layout), { hooks, mediaOrigin: MEDIA, outbound: (u) => u });
    const doc = forPreview(renderProfileDocument(compiled, sampleData(), { mediaOrigin: MEDIA }));
    expect(inlineRuntime(doc)).toBe(doc);
    expect(doc).not.toContain("<script");
  });
});
