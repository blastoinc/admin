import { call, recall } from "./rules.ts";

// Static files of the browser pages. blasto/delivery.blasto lists them and decides how long a browser may keep each one.
// They are the same for everybody. Never register a value that depends on a request, a session or stored data.
type Body = string | Uint8Array<ArrayBuffer>;
type Asset = { body: Body; hash: string };
const assets = new Map<string, Asset>();
const types: Record<string, string> = { css: "text/css", js: "text/javascript" };
const typeOf = (name: string) => name.endsWith(".woff2") ? "font/woff2" : types[name.split(".").at(-1)!] + ";charset=utf-8";

export function asset(name: string, body: Body) {
  assets.set(name, { body, hash: "" });
}
export const assetBody = (name: string) => assets.get(name)?.body;

async function hashed(file: Asset) {
  if (file.hash) return file.hash;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", typeof file.body === "string" ? new TextEncoder().encode(file.body) : file.body));
  return file.hash = Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
/** Fills in the content hashes that assetAddress puts in a page. */
export const hashAssets = () => Promise.all(Array.from(assets.values(), hashed));

/** An address that changes with the content. Without a hash the browser checks the file again on every use. */
export function assetAddress(name: string) {
  const hash = assets.get(name)?.hash;
  return "/assets/" + name + (hash ? "?v=" + hash : "");
}

export async function assetAnswer(name: string, version: string | null, seen: string | null) {
  const file = assets.get(name)!;
  const hash = await hashed(file), etag = `"${hash}"`;
  const same = call("delivery.seen", seen ?? "", etag) === "true";
  return new Response(same ? null : file.body, {
    status: same ? 304 : 200,
    headers: {
      "Content-Type": typeOf(name),
      "Cache-Control": recall("delivery.cache", "asset", version === hash),
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
