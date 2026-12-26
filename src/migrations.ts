import type { KeyValues, AdminStorage } from "./adapters/storage.ts";
import { normalizeBilling, type Billing } from "./billing.ts";
import { bool, check, choice, Failure, str, type Body } from "./input.ts";
import { call, flag } from "./rules.ts";

export const version = {
  api_version: "2026-12-22",
  capabilities: [
    "component_auto_updates",
    "versioned_migrations",
    "crash_recovery_rollback",
  ],
};
const components = ["core", "admin", "bots", "vibe", "pulse"];
const threshold = Number(call("recovery.threshold")),
  windowMs = Number(call("recovery.window"));
export const bootstrap = [
  "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,checksum TEXT NOT NULL,applied_at INTEGER NOT NULL,status TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS migration_locks(lock_key TEXT PRIMARY KEY,owner TEXT NOT NULL,acquired_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS system_snapshots(id TEXT PRIMARY KEY,label TEXT NOT NULL,schema_version INTEGER NOT NULL,state_json TEXT NOT NULL,checksum TEXT NOT NULL,created_at INTEGER NOT NULL,is_last_known_good INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS snapshot_chunks(snapshot_id TEXT NOT NULL,part INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(snapshot_id,part))",
  "CREATE TABLE IF NOT EXISTS recovery_events(id TEXT PRIMARY KEY,kind TEXT NOT NULL,component TEXT NOT NULL,message TEXT NOT NULL,snapshot_id TEXT,details_json TEXT NOT NULL,created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS free_premium_grants(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,license_id TEXT NOT NULL,email_hash TEXT NOT NULL,phone_hash TEXT,machine_hash TEXT,last_machine_transfer_at INTEGER,ip_hash TEXT NOT NULL,asn INTEGER NOT NULL,gate TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
  "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_email ON free_premium_grants(email_hash)",
  "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_phone ON free_premium_grants(phone_hash) WHERE phone_hash IS NOT NULL",
  "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_machine ON free_premium_grants(machine_hash) WHERE machine_hash IS NOT NULL",
  "CREATE INDEX IF NOT EXISTS free_premium_license ON free_premium_grants(license_id)",
  "CREATE INDEX IF NOT EXISTS free_premium_tenant ON free_premium_grants(tenant_id)",
  "CREATE TABLE IF NOT EXISTS free_premium_machines(machine_hash TEXT PRIMARY KEY,grant_id TEXT NOT NULL,tenant_id TEXT NOT NULL,first_seen_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS free_premium_velocity(bucket_key TEXT PRIMARY KEY,count INTEGER NOT NULL,expires_at INTEGER NOT NULL)",
];
type Migration = {
  version: number;
  name: string;
  sql: string;
  // Runs in the same transaction as sql. Checksums cover only the fields above.
  apply?: (kv: KeyValues) => void;
};
// Append only. Keep old readers working even after a data rollback.
export const migrations: Migration[] = [
  {
    version: 1,
    name: "Snapshot history",
    sql: "CREATE INDEX IF NOT EXISTS snapshot_history ON system_snapshots(created_at DESC)",
  },
  {
    version: 2,
    name: "Component crash history",
    sql: "CREATE INDEX IF NOT EXISTS crash_history ON recovery_events(kind,component,created_at)",
  },
  {
    version: 3,
    name: "Pricing v2 catalog and tier schema",
    sql: "CREATE INDEX IF NOT EXISTS recovery_snapshot_history ON recovery_events(snapshot_id,created_at)",
    apply(kv) {
      const billing = kv.get<Partial<Billing>>("billing");
      if (billing && (billing.pricing_version ?? 0) < 2) kv.put("billing", normalizeBilling(billing));
    },
  },
  {
    version: 4,
    name: "Blasto Free grants, machines and velocity",
    sql: [
      "CREATE TABLE IF NOT EXISTS free_premium_grants(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,license_id TEXT NOT NULL,email_hash TEXT NOT NULL,phone_hash TEXT,machine_hash TEXT,last_machine_transfer_at INTEGER,ip_hash TEXT NOT NULL,asn INTEGER NOT NULL,gate TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL)",
      "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_email ON free_premium_grants(email_hash)",
      "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_phone ON free_premium_grants(phone_hash) WHERE phone_hash IS NOT NULL",
      "CREATE UNIQUE INDEX IF NOT EXISTS free_premium_machine ON free_premium_grants(machine_hash) WHERE machine_hash IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS free_premium_license ON free_premium_grants(license_id)",
      "CREATE INDEX IF NOT EXISTS free_premium_tenant ON free_premium_grants(tenant_id)",
      "CREATE TABLE IF NOT EXISTS free_premium_machines(machine_hash TEXT PRIMARY KEY,grant_id TEXT NOT NULL,tenant_id TEXT NOT NULL,first_seen_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL)",
      "CREATE TABLE IF NOT EXISTS free_premium_velocity(bucket_key TEXT PRIMARY KEY,count INTEGER NOT NULL,expires_at INTEGER NOT NULL)",
    ].join(";"),
  },
];
const prefixes = ["tenant:", "license:", "invoice:", "code:", "audit:"];
const safeKey = "recovery:safe";
const pendingKey = "recovery:pending";
type PendingRecovery = { reason: string; component: string };
export async function checksum(data: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(data),
  );
  return Array.from(new Uint8Array(bytes), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
const freeTables = ["free_premium_grants", "free_premium_machines", "free_premium_velocity"] as const;
export function statements(sql: string) {
  return sql.split(";").map((part) => part.trim()).filter(Boolean);
}
function capture(kv: KeyValues, sql?: AdminStorage["sql"]) {
  const entries = prefixes.flatMap((prefix) => Array.from(kv.list({ prefix })));
  const billing = kv.get("billing"); // Includes deals, policy and bundles.
  if (billing !== undefined) entries.push(["billing", billing]);
  if (sql) {
    for (const table of freeTables) {
      try {
        entries.push(["free-sql:" + table, sql.exec("SELECT * FROM " + table).toArray()]);
      } catch {
        /* Schema 3 snapshots have no Blasto Free tables. */
      }
    }
  }
  return entries;
}
/** Accepts only pairs whose keys belong in a snapshot. */
function validEntries(entries: unknown): entries is [string, unknown][] {
  if (!Array.isArray(entries)) return false;
  for (let i = 0; i < entries.length; i += 500) {
    const pairs: unknown[] = entries.slice(i, i + 500);
    const keys = pairs.map((pair) =>
      Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" ? pair[0] : "");
    if (!flag("recovery.keys", ...keys)) return false;
  }
  return true;
}
type Snapshot = {
  id: string;
  label: string;
  schema_version: number;
  checksum: string;
  created_at: number;
  is_last_known_good: number;
};
const fields = "id,label,schema_version,checksum,created_at,is_last_known_good";
export class Recovery {
  private ready = false;
  private initialized = false;
  constructor(
    private storage: AdminStorage,
    private steps = migrations,
  ) {}
  // Boot again after the storage underneath was replaced.
  reset() {
    this.ready = this.initialized = false;
  }
  private get kv() {
    return this.storage.kv;
  }
  private query<T extends Record<string, SqlStorageValue>>(
    sql: string,
    ...args: SqlStorageValue[]
  ) {
    return this.storage.sql.exec<T>(sql, ...args).toArray();
  }
  get safe() {
    return !!this.kv.get(safeKey);
  }
  private history() {
    return this.query<{
      version: number;
      name: string;
      checksum: string;
      status: string;
      applied_at: number;
    }>("SELECT * FROM schema_migrations ORDER BY version");
  }
  private get schema() {
    return this.history().at(-1)?.version ?? 0;
  }
  private event(
    kind: string,
    id: string | null = null,
    component = "admin",
    details: Body = {},
  ) {
    this.query(
      "INSERT INTO recovery_events VALUES(?,?,?,?,?,?,?)",
      crypto.randomUUID(),
      kind,
      component,
      kind.replaceAll("_", " "),
      id,
      JSON.stringify(details),
      Date.now(),
    );
  }
  private async snapshot(label: string, guard?: () => void, promote = true) {
    const id = crypto.randomUUID(),
      schema = this.schema,
      json = JSON.stringify(capture(this.kv, this.storage.sql)),
      hash = await checksum(json);
    this.storage.transactionSync(() => {
      guard?.();
      // Stay below SQLite's row limit for large catalogs and audit histories.
      let state = json;
      if (json.length > 400000) {
        let part = 0;
        for (let start = 0; start < json.length;) {
          let end = Math.min(start + 400000, json.length);
          if (/[\uD800-\uDBFF]/.test(json[end - 1])) end--;
          this.query(
            "INSERT INTO snapshot_chunks VALUES(?,?,?)",
            id,
            part++,
            json.slice(start, end),
          );
          start = end;
        }
        state = JSON.stringify({ chunks: part });
      }
      if (promote)
        this.query(
          "UPDATE system_snapshots SET is_last_known_good=0 WHERE is_last_known_good=1",
        );
      this.query(
        "INSERT INTO system_snapshots VALUES(?,?,?,?,?,?,?)",
        id,
        label,
        schema,
        state,
        hash,
        Date.now(),
        Number(promote),
      );
      this.event("snapshot_created", id);
    });
    return id;
  }
  private async restore(id?: string, recovery?: PendingRecovery) {
    const [row] = this.query<Snapshot & { state_json: string }>(
      "SELECT * FROM system_snapshots WHERE " +
        (id ? "id=?" : "is_last_known_good=1"),
      ...(id ? [id] : []),
    );
    check(row, "Snapshot unavailable", 404);
    let state = row.state_json;
    if (state.startsWith("{")) {
      const chunks = this.query<{ payload: string }>(
        "SELECT payload FROM snapshot_chunks WHERE snapshot_id=? ORDER BY part",
        row.id,
      );
      check(
        chunks.length === JSON.parse(state).chunks,
        "Incomplete snapshot",
        409,
      );
      state = chunks.map((c) => c.payload).join("");
    }
    check(
      row.checksum === (await checksum(state)),
      "Snapshot checksum mismatch",
      409,
    );
    const entries = JSON.parse(state);
    check(validEntries(entries), "Invalid snapshot", 409);
    const current = capture(this.kv, this.storage.sql);
    // Preserve newer data for owner review without marking it as healthy.
    if (recovery && JSON.stringify(current) !== state)
      await this.snapshot(
        "Before automatic rollback (unverified)",
        undefined,
        false,
      );
    this.storage.transactionSync(() => {
      for (const [key] of current) if (!key.startsWith("free-sql:")) this.kv.delete(key);
      for (const table of freeTables) {
        try {
          this.query("DELETE FROM " + table);
        } catch {
          /* Tables appear with schema 4. */
        }
      }
      for (const [key, value] of entries) {
        if (key.startsWith("free-sql:")) {
          const table = key.slice("free-sql:".length);
          if (!freeTables.includes(table as typeof freeTables[number]) || !Array.isArray(value)) continue;
          for (const row of value as Record<string, SqlStorageValue>[]) {
            const names = Object.keys(row);
            this.query(
              `INSERT INTO ${table}(${names}) VALUES(${names.map(() => "?")})`,
              ...names.map((name) => row[name]),
            );
          }
          continue;
        }
        this.kv.put(key, value);
      }
      this.query(
        "UPDATE system_snapshots SET is_last_known_good=(id=?)",
        row.id,
      );
      this.event("rollback", row.id);
      if (recovery) {
        this.event(recovery.reason, row.id, recovery.component);
        this.kv.delete(pendingKey);
      }
    });
    return row.id;
  }
  private async recover(reason: string, component = "admin") {
    const recovery = { reason, component };
    this.storage.transactionSync(() => {
      this.kv.put(safeKey, reason);
      this.kv.put(pendingKey, recovery);
    });
    try {
      return await this.restore(undefined, recovery);
    } catch {
      this.kv.put(safeKey, "rollback_failed");
      this.kv.delete(pendingKey);
      try {
        this.event("rollback_failed", null, component, { reason });
      } catch {
        /* SQL bootstrap may itself have failed. */
      }
      return null;
    }
  }
  async boot(preview = false) {
    if (this.ready) return;
    try {
      for (const sql of bootstrap) this.query(sql);
      this.initialized = true;
      if (preview) return;
      const pending = this.kv.get<PendingRecovery>(pendingKey);
      if (pending) await this.recover(pending.reason, pending.component);
      else if (!this.safe) await this.run(false);
      this.ready = true;
    } catch (e) {
      if (e instanceof Failure && e.status === 423) throw e;
      if (!this.safe) await this.recover("boot_failed");
      this.ready = this.initialized;
    }
  }
  private async run(dry: boolean) {
    const owner = crypto.randomUUID(),
      now = Date.now();
    const lease = () =>
      this.query(
        "SELECT owner FROM migration_locks WHERE lock_key='schema' AND expires_at>?",
        Date.now(),
      )[0]?.owner;
    this.storage.transactionSync(() => {
      check(!lease(), "Migration locked", 423);
      this.query(
        "INSERT OR REPLACE INTO migration_locks VALUES('schema',?,?,?)",
        owner,
        now,
        now + 60000,
      );
    });
    try {
      const guard = () =>
        check(lease() === owner, "Migration lease expired", 423);
      const history = this.history();
      const plan = await Promise.all(
        this.steps.map(async (step) => ({
          ...step,
          checksum: await checksum(JSON.stringify(step)),
        })),
      );
      check(
        plan.every((s, i) => s.version === i + 1) &&
          history.every(
            (h, i) =>
              h.version === i + 1 &&
              h.status === "applied" &&
              h.checksum === plan[i]?.checksum &&
              h.name === plan[i].name,
          ),
        "Migration checksum or history mismatch",
        409,
      );
      const pending = plan.slice(history.length);
      if (pending.length && !dry) {
        try {
          await this.snapshot("Before schema v" + pending[0].version, guard);
        } catch (e) {
          if (e instanceof Failure) throw e;
          // No step started. Never overwrite intact data with an older backup.
          this.kv.put(safeKey, "snapshot_failed");
          throw new Failure("Pre-migration snapshot failed", 503);
        }
      }
      const preview = new Error();
      try {
        this.storage.transactionSync(() => {
          guard();
          for (const step of pending) {
            for (const sql of statements(step.sql)) this.query(sql);
            step.apply?.(this.kv);
            this.query(
              "INSERT INTO schema_migrations VALUES(?,?,?,?,?)",
              step.version,
              step.name,
              step.checksum,
              Date.now(),
              "applied",
            );
          }
          if (dry) throw preview;
          if (this.safe) {
            this.kv.delete(safeKey);
            this.event("resumed");
          }
          if (pending.length)
            this.event("migrated", null, "admin", { version: this.schema });
        });
      } catch (e) {
        if (e !== preview) throw e;
      }
      return {
        dry_run: dry,
        pending: pending.map((s) => s.version),
        schema_version: this.schema,
      };
    } catch (e) {
      if (!dry && !this.safe && !(e instanceof Failure && e.status === 423))
        await this.recover("migration_failed");
      throw e instanceof Failure ? e : new Failure("Migration failed", 500);
    } finally {
      this.query(
        "DELETE FROM migration_locks WHERE lock_key='schema' AND owner=?",
        owner,
      );
    }
  }
  health() {
    let schema_version = 0,
      last_known_good_snapshot: string | null = null;
    if (this.initialized) {
      schema_version = this.schema;
      last_known_good_snapshot =
        this.query<Snapshot>(
          "SELECT id FROM system_snapshots WHERE is_last_known_good=1",
        )[0]?.id ?? null;
    }
    return {
      ...version,
      schema_version,
      safe_mode: this.safe,
      last_known_good_snapshot,
      recovery_status: this.kv.get<string>(safeKey) ?? "healthy",
    };
  }
  private summary() {
    const since = Date.now() - windowMs;
    return components.map((component) => {
      const crashes = Number(
        this.query(
          "SELECT count(*) AS n FROM recovery_events WHERE kind='crash' AND component=? AND created_at>=? AND rowid>coalesce((SELECT max(rowid) FROM recovery_events WHERE kind='resumed'),0)",
          component,
          since,
        )[0].n,
      );
      return {
        component,
        crashes,
        health: call("recovery.health", component, crashes, this.safe),
        rollout_status: call("recovery.rollout", component, crashes, this.safe),
      };
    });
  }
  async route(action: string, b: Body) {
    switch (action) {
      case "GET /api/migrations/status": {
        const migrations = this.history(),
          components = this.summary(),
          status = this.kv.get<string>(safeKey) ?? "healthy";
        return {
          ...this.health(),
          migrations,
          watchdog: { threshold, window_ms: windowMs, components },
          events: this.query(
            "SELECT kind,component,snapshot_id,created_at FROM recovery_events ORDER BY rowid DESC LIMIT 20",
          ),
          show_history: flag(
            "recovery.showHistory",
            this.safe,
            status,
            components.some((c) => c.health === "degraded" || c.health === "safe_mode"),
            migrations.some((m) => m.status !== "applied"),
          ),
        };
      }
      case "POST /api/migrations/run":
        return {
          ...version,
          ...(await this.run(
            b.dry_run === undefined ? false : bool(b.dry_run),
          )),
        };
      case "GET /api/updates/components":
        return { ...version, components: this.summary() };
      case "GET /api/recovery/snapshots":
        return {
          ...version,
          snapshots: this.query<Snapshot>(
            "SELECT " +
              fields +
              " FROM system_snapshots ORDER BY created_at DESC,rowid DESC",
          ),
        };
      case "POST /api/recovery/snapshots": {
        check(!this.safe, "Cannot promote a snapshot in safe mode", 409);
        const id = await this.snapshot(
          b.label === undefined ? "Manual snapshot" : str(b.label, 1, 100),
        );
        return {
          ...version,
          snapshot_id: id,
          snapshot: this.query<Snapshot>(
            "SELECT " + fields + " FROM system_snapshots WHERE id=?",
            id,
          )[0],
        };
      }
      case "POST /api/recovery/rollback": {
        const snapshot_id = await this.restore(
          b.snapshot_id === undefined ? undefined : str(b.snapshot_id, 1, 100),
        );
        return { ...this.health(), snapshot_id };
      }
      case "POST /api/recovery/crash-report": {
        const component =
          b.component === undefined ? "admin" : choice(b.component, components);
        this.event("crash", null, component);
        const crashes = this.summary().find(
          (c) => c.component === component,
        )!.crashes;
        const snapshot_id =
          flag("recovery.loop", crashes, this.safe)
            ? await this.recover("crash_loop", component)
            : null;
        return { ...this.health(), component, crashes, threshold, snapshot_id };
      }
    }
  }
}
