import type { AdminStorage, KeyValues } from "./storage.ts";
import { bootstrap, migrations, statements } from "../migrations.ts";
import { Failure } from "../input.ts";

// A null body deletes the record.
export interface Row {
  kind: string;
  id: string;
  body: string | null;
}
export interface Session {
  // Creates missing tables. Returns null for a database Admin has never written.
  revision(): Promise<string | null>;
  load(): Promise<Row[]>;
  // Writes everything in one transaction, or returns false if the revision moved.
  push(expected: string | null, next: string, rows: Row[]): Promise<boolean>;
  close(): Promise<void>;
}
export type Connect = () => Promise<Session>;

/** The database did not answer in time. A new Durable Object gets a new connection. */
export class Stalled extends Error {}

// Migration leases stay local. Every other table is copied with its rowid because queries order by it.
const tables: Record<string, string> = {
  schema_migrations: "version",
  system_snapshots: "rowid",
  snapshot_chunks: "rowid",
  recovery_events: "rowid",
  free_premium_grants: "id",
  free_premium_machines: "machine_hash",
  free_premium_velocity: "bucket_key",
};
type Values = Record<string, SqlStorageValue>;
const store = (revision: string) => revision.split(":")[0];

// Admin logic is synchronous, so it runs on a SQLite working copy. The database holds the
// committed records: a request succeeds only after its changes are stored there.
export function mirror(local: AdminStorage, connect: Connect, reloaded = () => {}) {
  const query = <T extends Values>(sql: string, ...args: SqlStorageValue[]) =>
    local.sql.exec<T>(sql, ...args).toArray();
  const mark = (id: string) => {
    query("INSERT OR REPLACE INTO mirror_journal VALUES('kv',?)", id);
  };
  const kv: KeyValues = {
    get: <T>(key: string) => local.kv.get<T>(key),
    put(key, value) {
      mark(key);
      local.kv.put(key, value);
    },
    delete(key) {
      mark(key);
      return local.kv.delete(key);
    },
    list: <T>(options: { prefix: string; reverse?: boolean; limit?: number }) =>
      local.kv.list<T>(options),
  };
  const storage: AdminStorage = {
    kv,
    sql: local.sql,
    transactionSync: (fn) => local.transactionSync(fn),
  };

  let prepared = false;
  function prepare() {
    query("CREATE TABLE IF NOT EXISTS mirror_state(id INTEGER PRIMARY KEY,revision TEXT NOT NULL)");
    query("CREATE TABLE IF NOT EXISTS mirror_journal(kind TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(kind,id))");
    for (const sql of bootstrap) query(sql);
    for (const [table, key] of Object.entries(tables))
      for (const [event, row] of [["INSERT", "NEW"], ["UPDATE", "NEW"], ["DELETE", "OLD"]])
        query(
          `CREATE TRIGGER IF NOT EXISTS mirror_${table}_${event} AFTER ${event} ON ${table} BEGIN ` +
            `INSERT OR REPLACE INTO mirror_journal VALUES('${table}',${row}.${key}); END`,
        );
  }
  const entries = () => Array.from(local.kv.list({ prefix: "" }));
  const select = (table: string) => `SELECT ${tables[table]} AS mirror_id,* FROM ${table}`;
  function read({ kind, id }: { kind: string; id: string }): Row {
    const value = kind === "kv"
      ? local.kv.get(id)
      : query(select(kind) + ` WHERE ${tables[kind]}=?`, tables[kind] === "rowid" || tables[kind] === "version" ? Number(id) : id)[0];
    return { kind, id, body: value === undefined ? null : JSON.stringify(value) };
  }
  const everything = (): Row[] => [
    ...entries().map(([id, value]) => ({ kind: "kv", id, body: JSON.stringify(value) })),
    ...Object.keys(tables).flatMap((kind) =>
      query(select(kind)).map((row) => ({
        kind, id: String(row.mirror_id), body: JSON.stringify(row),
      }))),
  ];
  function settle(revision: string) {
    local.transactionSync(() => {
      query("DELETE FROM mirror_journal");
      query("INSERT OR REPLACE INTO mirror_state VALUES(1,?)", revision);
    });
  }
  function replace(rows: Row[], revision: string) {
    local.transactionSync(() => {
      for (const [key] of entries()) local.kv.delete(key);
      for (const table of Object.keys(tables)) query("DROP TABLE IF EXISTS " + table);
      prepare();
      const applied = new Set(
        rows.filter((row) => row.kind === "schema_migrations").map((row) => Number(row.id)),
      );
      for (const step of migrations) if (applied.has(step.version))
        for (const sql of statements(step.sql)) query(sql);
      for (const { kind, id, body } of rows) {
        const value = JSON.parse(body!);
        if (kind === "kv") {
          local.kv.put(id, value);
          continue;
        }
        const key = tables[kind];
        if (!key) throw Error("Unknown record kind");
        const { mirror_id, ...columns } = value;
        delete columns[key];
        const names = [key, ...Object.keys(columns)];
        query(
          `INSERT INTO ${kind}(${names}) VALUES(${names.map(() => "?")})`,
          mirror_id, ...Object.values<SqlStorageValue>(columns),
        );
      }
      settle(revision);
    });
    reloaded();
  }

  const current = () =>
    query<{ revision: string }>("SELECT revision FROM mirror_state")[0]?.revision;
  // False means another writer moved the database while it was being read.
  async function pull(session: Session) {
    const remote = await session.revision();
    if (!prepared) {
      local.transactionSync(prepare);
      prepared = true;
    }
    if (remote === null) {
      const next = crypto.randomUUID() + ":" + crypto.randomUUID();
      if (!(await session.push(null, next, everything()))) return false;
      settle(next);
      return true;
    }
    const known = current();
    // Leftover journal entries come from a push that failed or was never confirmed.
    if (known === remote && !query("SELECT 1 FROM mirror_journal LIMIT 1").length) return true;
    // With Core sign-in there is no local owner, so tenants also mark a used installation.
    const used = local.kv.get("owner") ||
      Array.from(local.kv.list({ prefix: "tenant:", limit: 1 })).length;
    if (used && (!known || store(known) !== store(remote)))
      throw new Failure("DATABASE_MISMATCH", 503);
    const rows = await session.load();
    if ((await session.revision()) !== remote) return false;
    replace(rows, remote);
    return true;
  }
  async function push(session: Session) {
    const rows = query<{ kind: string; id: string }>("SELECT kind,id FROM mirror_journal").map(read);
    if (!rows.length) return true;
    const known = current()!;
    const next = store(known) + ":" + crypto.randomUUID();
    if (!(await session.push(known, next, rows))) return false;
    settle(next);
    return true;
  }
  async function attempt<T>(work: () => Promise<T>) {
    let session: Session | undefined;
    try {
      session = await connect();
      // Work has no effects outside the working copy, so it can repeat after a conflict.
      for (let tries = 0; tries < 5; tries++) {
        if (!(await pull(session))) continue;
        const value = await work();
        if (await push(session)) return value;
      }
      throw Error("Too many concurrent writers");
    } catch (error) {
      if (error instanceof Failure || error instanceof Stalled) throw error;
      // Other messages can quote record contents, so log only driver codes and D1 errors.
      const { code, name, message = "" } = error as { code?: string; name?: string; message?: string };
      console.error("Admin database request failed", code ?? (message.startsWith("D1_") ? message : name));
      throw new Failure("DATABASE_UNAVAILABLE", 503);
    } finally {
      await session?.close().catch(() => {});
    }
  }
  let pending: Promise<unknown> = Promise.resolve();
  return {
    storage,
    run<T>(work: () => Promise<T>): Promise<T> {
      const result = pending.then(() => attempt(work));
      pending = result.catch(() => {});
      return result;
    },
  };
}

// Without a selected database the working copy is authoritative again and may diverge,
// so forget which database it matched.
export function detach(local: AdminStorage) {
  const query = (sql: string) => local.sql.exec(sql).toArray();
  if (!query("SELECT name FROM sqlite_master WHERE name='mirror_state'").length) return;
  local.transactionSync(() => {
    for (const table of Object.keys(tables))
      for (const event of ["INSERT", "UPDATE", "DELETE"])
        query(`DROP TRIGGER IF EXISTS mirror_${table}_${event}`);
    query("DROP TABLE IF EXISTS mirror_journal");
    query("DROP TABLE mirror_state");
  });
}
