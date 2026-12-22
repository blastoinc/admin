import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";

// Structural contract shared by AdminDO and native stores.
export interface KeyValues {
  get<T = unknown>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
  list<T = unknown>(options: {prefix: string; reverse?: boolean; limit?: number}): Iterable<[string, T]>;
}
export interface AdminStorage {
  kv: KeyValues;
  transactionSync<T>(fn: () => T): T;
  sql: {
    exec<T extends Record<string, SqlStorageValue>>(sql: string, ...args: SqlStorageValue[]): {
      toArray(): T[];
    };
  };
}

export function sqlite(path: string, Driver = DatabaseSync) {
  const db = new Driver(path);
  db.exec("CREATE TABLE IF NOT EXISTS admin_kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
  const rows = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args);
  const kv: KeyValues = {
    get<T>(k: string): T | undefined {
      const row = rows("SELECT v FROM admin_kv WHERE k=?", k)[0];
      return row ? JSON.parse(String(row.v)) : undefined;
    },
    put(k: string, v: unknown) {
      rows("INSERT OR REPLACE INTO admin_kv VALUES (?,?)", k, JSON.stringify(v));
    },
    delete(k: string) {
      rows("DELETE FROM admin_kv WHERE k=?", k);
      return !!rows("SELECT changes() AS n")[0].n;
    },
    list<T>({prefix, reverse = false, limit = -1}: {prefix: string; reverse?: boolean; limit?: number}) {
      return rows("SELECT k,v FROM admin_kv WHERE substr(k,1,length(?))=? ORDER BY k " +
        (reverse ? "DESC" : "ASC") + " LIMIT ?", prefix, prefix, limit)
        .map(({k,v}): [string,T] => [String(k), JSON.parse(String(v))]);
    },
  };
  const storage: AdminStorage = {
    kv,
    sql: { exec<T extends Record<string, SqlStorageValue>>(sql: string, ...args: SqlStorageValue[]) {
      const result = rows(sql, ...args);
      return { toArray: () => result as T[] };
    }},
    transactionSync<T>(fn: () => T) {
      db.exec("SAVEPOINT admin_write");
      try {
        const value = fn();
        db.exec("RELEASE admin_write");
        return value;
      } catch (err) {
        db.exec("ROLLBACK TO admin_write; RELEASE admin_write");
        throw err;
      }
    },
  };
  return {
    storage,
    changes: () => Number(rows("SELECT total_changes() AS n")[0].n),
    close: () => db.close(),
  };
}

type Work<T> = (storage: AdminStorage, flush: () => Promise<void>) => Promise<T>;
export interface Backend {
  run<T>(work: Work<T>): Promise<T>;
  close(): Promise<void>;
}
export function localDatabase(path: string): Backend {
  const db = sqlite(path);
  return {
    run: work => work(db.storage, async () => {}),
    async close() { db.close(); },
  };
}

export interface PgClient {
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{rows: {image: Uint8Array | null}[]}>;
  end(): Promise<void>;
  on(event: "error", listener: () => void): void;
}
// A session lock spans both commits. SMTP runs after the first commit, outside SQL transactions.
export async function postgres(connectionString: string): Promise<Backend> {
  const { default: pg } = await import("pg");
  return {
    async run<T>(work: Work<T>) {
      const client: PgClient = new pg.Client({connectionString});
      client.on("error", () => {}); // Pending and subsequent queries reject on disconnect.
      const dir = await mkdtemp("/tmp/blasto-");
      const path = dir + "/admin.db";
      try {
        await client.connect();
        await client.query("SELECT pg_advisory_lock(76432019)");
        await client.query("CREATE TABLE IF NOT EXISTS blasto_admin(id integer PRIMARY KEY, image bytea NOT NULL)");
        const {rows} = await client.query("SELECT image FROM blasto_admin WHERE id=1");
        if (rows[0]?.image) await writeFile(path, rows[0].image);
        const db = sqlite(path);
        let saved = rows.length ? db.changes() : -1;
        const flush = async () => {
          const changes = db.changes();
          if (changes === saved) return;
          await client.query("INSERT INTO blasto_admin VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET image=excluded.image",
            [await readFile(path)]);
          saved = changes;
        };
        try {
          const result = await work(db.storage, flush);
          await flush();
          return result;
        } finally { db.close(); }
      } finally {
        try { await client.end(); } finally { await rm(dir, {recursive:true, force:true}); }
      }
    },
    async close() {},
  };
}
