// Narrow native boundaries keep the Worker type environment free of Node globals.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] };
    close(): void;
  }
}
declare module "node:fs/promises" {
  export function mkdir(path: string, options: {recursive: true}): Promise<unknown>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function readFile(path: string): Promise<Uint8Array>;
  export function writeFile(path: string, data: Uint8Array): Promise<void>;
  export function rename(from: string, to: string): Promise<void>;
  export function rm(path: string, options: {force: true; recursive?: boolean}): Promise<void>;
}
declare module "node:net" {
  export interface Socket {
    on(event: "data", fn: (data: Uint8Array) => void): this;
    on(event: "error" | "close", fn: () => void): this;
    setTimeout(ms: number, fn: () => void): void;
    write(data: string): void;
    destroy(): void;
  }
  export function connect(port: number, host: string): Socket;
}
declare module "node:tls" {
  export function connect(options: {host: string; port: number; servername: string}): import("node:net").Socket;
}
declare module "node:process" {
  export const env: Record<string, string | undefined>;
  export function once(event: string, fn: () => void): void;
}
declare module "node:http" {
  interface Incoming extends AsyncIterable<Uint8Array> {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
  }
  interface Outgoing {
    writeHead(status: number, headers?: Record<string, string | string[]>): void;
    end(body?: Uint8Array): void;
  }
  export function createServer(fn: (req: Incoming, res: Outgoing) => void): {
    listen(port: number, host: string): void;
    close(fn: () => void): void;
  };
}
declare module "pg" {
  const pg: { Client: new (config: {connectionString: string}) => import("./storage.ts").PgClient };
  export default pg;
}
