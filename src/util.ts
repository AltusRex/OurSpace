const encoder = new TextEncoder();
/** UTF-8 byte length; works in Node and browsers. */
export function byteLength(s: string): number {
  return encoder.encode(s).length;
}
