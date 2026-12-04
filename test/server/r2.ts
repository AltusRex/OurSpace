/** An in-memory R2 bucket for tests (the slice in server/shared/r2.ts). */
import type { R2Bucket, R2Object } from "../../server/shared/r2.js";

export function createTestR2(): R2Bucket & { objects: Map<string, { bytes: Uint8Array<ArrayBuffer>; type?: string }> } {
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; type?: string }>();
  return {
    objects,
    async put(key, value, opts) {
      objects.set(key, { bytes: new Uint8Array(value instanceof ArrayBuffer ? value : value.slice().buffer), type: opts?.httpMetadata?.contentType });
      return {};
    },
    async get(key, opts): Promise<R2Object | null> {
      const o = objects.get(key);
      if (!o) return null;
      const bytes = opts ? o.bytes.slice(opts.range.offset, opts.range.offset + opts.range.length) : o.bytes;
      return { body: new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), size: o.bytes.length, etag: `"${o.bytes.length}"`, httpMetadata: { contentType: o.type } };
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
}
