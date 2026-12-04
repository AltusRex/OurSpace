/**
 * The slice of Cloudflare's R2 API the Workers use (declared here, like D1, so the server code
 * type-checks next to the Node tests; test/server/r2.ts implements it in memory).
 *
 * Photos live in the `ourspace-photos` bucket under `photos/<random>.<ext>`. The random part is
 * 128 bits, so a photo's address can't be guessed; the content Worker serves it at
 * `<content origin>/p/<random>.<ext>`.
 */
import { randomBytes, toB64url } from "./crypto.js";

export interface R2Object {
  body: ReadableStream<Uint8Array>;
  size: number;
  etag: string;
  httpMetadata?: { contentType?: string };
}

export interface R2Bucket {
  put(key: string, value: Uint8Array | ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  get(key: string, opts?: { range: { offset: number; length: number } }): Promise<R2Object | null>;
  delete(keys: string | string[]): Promise<void>;
}

export const PHOTO_PATH = /^\/p\/([A-Za-z0-9_-]{22}\.(?:jpg|png|gif|webp))$/;

export const newPhotoKey = (ext: string): string => `photos/${toB64url(randomBytes(16))}.${ext}`;

/** The public address of a stored photo on the content origin. */
export const photoUrl = (contentOrigin: string, objectKey: string): string => `${new URL(contentOrigin).origin}/p/${objectKey.slice("photos/".length)}`;

/** Deletes objects in batches of 1000 (R2's limit per call). */
export async function deleteObjects(bucket: R2Bucket, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}
