/** A fake internet for save-time checks and the media proxy. */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);

export const pages: Record<string, () => Response> = {
  "https://pics.test/me.png": () => new Response(PNG, { headers: { "Content-Type": "image/png", "Content-Length": String(PNG.length) } }),
  "https://music.test/song.mp3": () => new Response("ID3", { headers: { "Content-Type": "audio/mpeg" } }),
  "https://pics.test/page.html": () => new Response("<html>", { headers: { "Content-Type": "text/html" } }),
  "https://pics.test/huge.png": () => new Response(PNG, { headers: { "Content-Type": "image/png", "Content-Length": String(50 * 1024 * 1024) } }),
  "https://bit.ly/shop": () => new Response(null, { status: 301, headers: { Location: "https://www.etsy.com/shop/me" } }),
  "https://bit.ly/art": () => new Response(null, { status: 302, headers: { Location: "/real" } }),
  "https://bit.ly/real": () => new Response("ok", { headers: { "Content-Type": "text/html" } }),
  "https://example.test/zine": () => new Response("ok", { headers: { "Content-Type": "text/html" } }),
};

export const calls: string[] = [];

export async function fakeFetch(input: string | Request, _init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input.url;
  calls.push(url);
  const page = pages[url];
  return page ? page() : new Response("not found", { status: 404, headers: { "Content-Type": "text/html" } });
}
