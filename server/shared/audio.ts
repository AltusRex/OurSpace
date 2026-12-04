/** Testbed accepts MPEG Layer III only. Strip ID3v2/ID3v1 tags, check complete frame boundaries. */
export const MAX_AUDIO_BYTES = 16 * 1024 * 1024; // absolute parser ceiling, regardless of admin settings
export const AUDIO_PATH = /^\/a\/([A-Za-z0-9_-]{22}\.mp3)$/;
export function cleanMp3(bytes: Uint8Array): Uint8Array | null {
  let start = 0, end = bytes.length;
  if (end < 4 || end > MAX_AUDIO_BYTES) return null;
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    if (end < 10 || bytes[3] < 2 || bytes[3] > 4 || bytes.slice(6, 10).some(n => n > 127)) return null;
    start = 10 + bytes[6] * 2097152 + bytes[7] * 16384 + bytes[8] * 128 + bytes[9];
    if (bytes[3] === 4 && (bytes[5] & 16)) start += 10;
  }
  if (end >= 128 && bytes[end - 128] === 84 && bytes[end - 127] === 65 && bytes[end - 126] === 71) end -= 128;
  let at = start, frames = 0;
  const rates1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
  const rates2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  const hz = [44100, 48000, 32000];
  while (at + 4 <= end) {
    const b = bytes[at + 1], c = bytes[at + 2];
    if (bytes[at] !== 255 || (b & 224) !== 224 || (b & 6) !== 2) return null;
    const version = (b >> 3) & 3, rate = (c >> 4) & 15, sample = (c >> 2) & 3;
    if (version === 1 || sample === 3 || rate === 0 || rate === 15) return null;
    const sampleRate = hz[sample] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const frameSize = Math.floor((version === 3 ? 144000 * rates1[rate] : 72000 * rates2[rate]) / sampleRate) + ((c >> 1) & 1);
    if (frameSize < 4 || at + frameSize > end) return null;
    at += frameSize; frames++;
  }
  return frames >= 2 && at === end ? bytes.subarray(start, end) : null;
}

export function audioUrl(origin: string, key: string): string { return `${new URL(origin).origin}/a/${key.slice("audio/".length)}`; }

/** Single inclusive HTTP byte range. No multipart ranges. */
export function audioRange(header: string | null, size: number): { offset: number; length: number } | null | false {
  if (!header) return null;
  const m = /^bytes=(\d{0,12})-(\d{0,12})$/.exec(header);
  if (!m || (!m[1] && !m[2])) return false;
  if (!m[1]) { const length = Math.min(size, Number(m[2])); return length > 0 ? { offset: size - length, length } : false; }
  const offset = Number(m[1]), end = m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  return offset < size && end >= offset ? { offset, length: end - offset + 1 } : false;
}
