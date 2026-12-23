import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";

export interface Objects {
  get(key: string): Promise<Uint8Array | null>;
  /** Streams large objects where the backend can, so they never have to fit in memory. */
  open?(key: string): Promise<ReadableStream | null>;
  put(key: string, value: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
}
export { r2 } from "./r2.ts";
const bytes = (s: string) => new TextEncoder().encode(s);
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), n => n.toString(16).padStart(2,"0")).join("");
const hash = async (data: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", data));
export function localObjects(root: string): Objects {
  const path = async (key: string) => root + "/" + await hash(bytes(key));
  return {
    async get(key) {
      try { return await readFile(await path(key)); }
      catch (e) {
        if ((e as {code?: string}).code === "ENOENT") return null;
        throw e;
      }
    },
    async put(key, value) {
      await mkdir(root, {recursive:true});
      const tmp = root + "/" + crypto.randomUUID();
      await writeFile(tmp, value);
      await rename(tmp, await path(key));
    },
    async delete(key) { await rm(await path(key), {force:true}); },
  };
}
async function mac(secret: ArrayBuffer | Uint8Array, value: string) {
  const key = await crypto.subtle.importKey("raw", secret, {name:"HMAC", hash:"SHA-256"}, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, bytes(value));
}
const escapePart = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g,
  c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
export function s3(env: Record<string,string | undefined>, send = fetch): Objects {
  const { S3_ENDPOINT, S3_BUCKET, AWS_REGION: region = "us-east-1",
    AWS_ACCESS_KEY_ID: id, AWS_SECRET_ACCESS_KEY: secret, AWS_SESSION_TOKEN: token } = env;
  if (!S3_ENDPOINT || !S3_BUCKET || !id || !secret) throw Error("Missing S3 configuration");
  const endpoint = new URL(S3_ENDPOINT);
  const bucket = escapePart(S3_BUCKET);
  async function request(method: string, key: string, body?: Uint8Array) {
    if (!key || key.split("/").some(p => p === "." || p === "..")) throw Error("Invalid object key");
    const path = "/" + bucket + "/" + key.split("/").map(escapePart).join("/");
    const stamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g,"");
    const date = stamp.slice(0,8);
    const digest = await hash(body ?? new Uint8Array());
    const headers: Record<string,string> = {host:endpoint.host, "x-amz-content-sha256":digest, "x-amz-date":stamp};
    if (token) headers["x-amz-security-token"] = token;
    const signed = Object.keys(headers).join(";");
    const canonical = [method,path,"",Object.entries(headers).map(([k,v]) => k + ":" + v + "\n").join(""),signed,digest].join("\n");
    const scope = date + "/" + region + "/s3/aws4_request";
    let signing: ArrayBuffer | Uint8Array = bytes("AWS4" + secret);
    for (const part of scope.split("/")) signing = await mac(signing, part);
    const signature = hex(await mac(signing, ["AWS4-HMAC-SHA256",stamp,scope,await hash(bytes(canonical))].join("\n")));
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
    const response = await send(endpoint.origin + path, {method, headers, body, redirect:"error"});
    if (!response.ok && !(method === "GET" && response.status === 404)) throw Error("S3 request failed");
    return response;
  }
  return {
    async get(key) {
      const res = await request("GET", key);
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    },
    async put(key, value) { await (await request("PUT", key, value)).arrayBuffer(); },
    async delete(key) { await (await request("DELETE", key)).arrayBuffer(); },
  };
}
