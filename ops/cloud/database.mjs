// Deployment tooling only. Never imported into a Worker or public service.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createConnection } from "mysql2/promise";

const companions = {
  "command-center": ["cc_tenant", "cc_snapshot", "cc_audit", "cc_license"],
  vibe: ["vibe_documents", "vibe_document_parts", "vibe_document_rows"],
  pulse: ["pulse_meta", "pulse_kv"],
  bots: ["bots_meta", "bots_kv"],
};
const snapshots = ["foreman_state", "foreman_health", "foreman_checkpoints"];
const q = value => {
  if (!/^[a-z0-9_]{1,64}$/.test(value)) throw Error("unexpected SQL identifier");
  return String.fromCharCode(96) + value + String.fromCharCode(96);
};
const query = async (db, sql, args = []) => (await db.query(sql, args))[0];

export const connect = async (cluster, { user, password }) => {
  const db = await createConnection({
    host: cluster.host, port: cluster.port, user, password,
    ssl: { ca: readFileSync(cluster.ca), rejectUnauthorized: true, verifyIdentity: true, minVersion: "TLSv1.2" },
    supportBigNumbers: true, bigNumberStrings: true, dateStrings: true, connectTimeout: 15000,
  });
  const [tls] = await query(db, "SHOW SESSION STATUS LIKE 'Ssl_cipher'");
  if (!tls?.Value) { await db.end(); throw Error("MySQL requires verified TLS"); }
  return db;
};

export function schemaStatements(sql) {
  const entries = sql.replace(/^--.*$/gm, "").split(";").map(s => s.trim()).filter(Boolean);
  if (entries.length !== 5 || !entries.every(s => s.startsWith("CREATE TABLE IF NOT EXISTS ")))
    throw Error("unexpected managed schema version");
  return entries;
}

export class Database {
  constructor({ job, cluster, connection, schema }) {
    this.id = job.id;
    this.cluster = cluster;
    this.user = job.db_user;
    this.name = job.database;
    this.db = connection;
    this.schema = schemaStatements(schema);
    this.tables = ["blasto_core_rows", ...snapshots,
      ...job.price.products.flatMap(app => companions[app] ?? [])];
    if (!/^bc[a-f0-9]{28}$/.test(this.name) || this.name !== this.user ||
        this.name !== "bc" + this.id.replaceAll("-", "").slice(0, 28)) throw Error("database identity mismatch");
    this.account = "'" + this.user + "'@'%'";
    this.proof = this.id + "/" + cluster;
  }

  run(sql, params) { return query(this.db, sql, params); }
  async row() {
    const [record] = await this.run("SELECT * FROM blasto_workspace WHERE slot=1");
    if (record?.workspace_id !== this.id || record.cluster_name !== this.cluster)
      throw Error("database placement mismatch");
    return record;
  }

  async open() {
    await this.run("USE " + q(this.name));
    return this.row();
  }

  async loginOwner() {
    const rows = await this.run("SELECT HOST, ATTRIBUTE FROM information_schema.USER_ATTRIBUTES WHERE USER=?", [this.user]);
    if (!rows.length) return false;
    const tag = rows[0].ATTRIBUTE;
    if (rows.length !== 1 || rows[0].HOST !== "%" ||
        (typeof tag === "string" ? JSON.parse(tag) : tag)?.blasto_cloud !== this.proof)
      throw Error("unrelated database login");
    return true;
  }

  async setup(password) {
    // The caller serializes by UUID. Do not take over a pre-existing database
    // unless both the workspace marker and the operator's encrypted journal match.
    const existing = await this.run("SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?", [this.name]);
    const account = await this.loginOwner();
    if (!existing.length) {
      if (account) throw Error("orphaned database login");
      await this.run("CREATE DATABASE " + q(this.name) + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin");
      await this.run("USE " + q(this.name));
      await this.run(this.schema[0]);
      await this.run("INSERT INTO blasto_workspace(slot,workspace_id,cluster_name,serving) VALUES(1,?,?,0)", [this.id, this.cluster]);
    }
    const source = await this.open();
    if (Number(source.serving)) throw Error("database already in service");
    for (const sql of this.schema.slice(1)) await this.run(sql);
    if (!account) await this.run("CREATE USER " + this.account + " IDENTIFIED BY ?" +
      " REQUIRE SSL ATTRIBUTE ?", [password, JSON.stringify({ blasto_cloud: this.proof })]);
    const grant = (table, rights) => this.run("GRANT " + rights + " ON " + q(this.name) + "." + q(table) + " TO " + this.account);
    await grant("blasto_workspace", "SELECT, UPDATE (revision)");
    for (const table of this.tables) {
      // Companion adapters issue CREATE TABLE IF NOT EXISTS for their own named tables.
      // They do not get CREATE on the schema or ALTER, DROP, FILE or GRANT OPTION.
      await grant(table, "SELECT, INSERT, UPDATE, DELETE" + (table === "blasto_core_rows" ? "" : ", CREATE"));
    }
  }

  // Bound user additions during payment reconciliation. A change of ceiling
  // invalidates concurrent Core commits even if the license check is cached.
  async ceiling(seats) {
    const row = await this.open();
    if (!Number(row.serving) || !Number.isSafeInteger(seats) || seats < 1 || seats > 65535)
      throw Error("invalid seat ceiling");
    const result = await this.run("UPDATE blasto_workspace SET seat_limit=? WHERE slot=1 AND workspace_id=? AND cluster_name=? AND serving=1",
      [seats, this.id, this.cluster]);
    if (result.affectedRows !== 1 || Number((await this.row()).seat_limit) !== seats) throw Error("placement changed");
  }

  async serving(enable) {
    await this.open();
    if (!await this.loginOwner()) throw Error("missing database login");
    if (!enable) await this.run("ALTER USER " + this.account + " ACCOUNT LOCK");
    const result = await this.run("UPDATE blasto_workspace SET serving=? WHERE slot=1 AND workspace_id=? AND cluster_name=?",
      [enable ? 1 : 0, this.id, this.cluster]);
    if (result.affectedRows !== 1) throw Error("placement changed");
    if (enable) await this.run("ALTER USER " + this.account + " ACCOUNT UNLOCK");
    else await this.drained();
  }

  async drained() {
    // PROCESS is required to see other sessions. Never kill client connections.
    const privileges = await this.run("SHOW GRANTS FOR CURRENT_USER()");
    if (!privileges.some(row => /\b(PROCESS|ALL PRIVILEGES)\b.* ON \*\.\*/i.test(Object.values(row)[0])))
      throw Error("operator cannot confirm drain");
    if ((await this.run("SELECT 1 FROM information_schema.PROCESSLIST WHERE USER=? LIMIT 1", [this.user])).length)
      throw Error("workspace connections still draining");
  }

  async inventory() {
    const tables = (await this.run("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME",
      [this.name])).map(t => t.name);
    if (!tables.includes("blasto_workspace") || tables.some(t => t !== "blasto_workspace" && !this.tables.includes(t)))
      throw Error("unrecognized table prevents a safe move");
    return tables.filter(t => t !== "blasto_workspace");
  }

  async copyTable(table, dest) {
    const name = q(table);
    const pk = await this.run("SHOW INDEX FROM " + name + " WHERE Key_name='PRIMARY'");
    if (!pk.length) throw Error("missing primary key");
    const order = pk.sort((a, b) => a.Seq_in_index - b.Seq_in_index).map(k => q(k.Column_name)).join(",");
    let count = 0;
    const hash = createHash("sha256");
    for (;;) {
      // Both placements are fenced. Page by a deterministic primary-key order.
      const rows = await this.run("SELECT * FROM " + name + " ORDER BY " + order + " LIMIT 16 OFFSET ?", [count]);
      if (!rows.length) break;
      for (const row of rows) {
        hash.update(JSON.stringify(row)).update("\n");
        if (dest) {
          const columns = Object.keys(row);
          // A retry may encounter an already copied key. The final digest checks the contents.
          await dest.run("INSERT INTO " + name + " (" + columns.map(q) + ") VALUES (" +
            columns.map(() => "?") + ") ON DUPLICATE KEY UPDATE " + q(columns[0]) + "=" + q(columns[0]), Object.values(row));
        }
        count++;
      }
    }
    return { count, sha256: hash.digest("hex") };
  }

  async copyTo(dest) {
    if (dest.id !== this.id || dest.cluster === this.cluster) throw Error("invalid move");
    const a = await this.open(), b = await dest.open();
    if (Number(a.serving) || Number(b.serving)) throw Error("both databases must be fenced");
    await this.drained();
    await dest.drained();
    const tables = await this.inventory();
    if ((await dest.inventory()).some(t => !tables.includes(t))) throw Error("destination has additional tables");
    const proof = {};
    for (const table of tables) {
      const [ddl] = await this.run("SHOW CREATE TABLE " + q(table));
      const create = ddl["Create Table"];
      if (!create?.startsWith("CREATE TABLE " + q(table) + " (") || !create.includes("ENGINE=InnoDB"))
        throw Error("unsupported managed table");
      await dest.run(create.replace(/^CREATE TABLE /, "CREATE TABLE IF NOT EXISTS "));
      proof[table] = await this.copyTable(table, dest);
      const check = await dest.copyTable(table);
      if (check.count !== proof[table].count || check.sha256 !== proof[table].sha256)
        throw Error("row verification failed");
    }
    const end = await this.row();
    if (Number(end.serving) || end.revision !== a.revision || end.seat_limit !== a.seat_limit) throw Error("source changed");
    await dest.run("UPDATE blasto_workspace SET revision=?,seat_limit=? WHERE slot=1 AND serving=0 AND workspace_id=? AND cluster_name=?",
      [a.revision, a.seat_limit, this.id, dest.cluster]);
    const target = await dest.row();
    if (Number(target.serving) || target.revision !== a.revision || target.seat_limit !== a.seat_limit) throw Error("destination changed");
    return proof;
  }
}
