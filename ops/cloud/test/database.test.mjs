// Refuse all non-loopback hosts. Only use fresh, disposable MySQL 8 test containers.
import test from "node:test";
import assert from "node:assert/strict";
import { createConnection } from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Database } from "../database.mjs";

export function fixtureJob(slug) {
  const id = randomUUID(), token = id.replaceAll("-", ""), name = "bc" + token.slice(0,28);
  const host = slug + ".core.blasto.dev";
  return { id, database: name, db_user: name, host, slug, bucket: "blasto-cloud-" + token,
    price: { products: ["core", "command-center", "pulse", "vibe", "bots"], seats: 2 } };
}

test("two clients share one server with isolated grants and one moves to another", {
  skip: !process.env.LOCAL_CLOUD_MYSQL && "Set LOCAL_CLOUD_MYSQL to the two local test ports",
}, async t => {
  const ports = process.env.LOCAL_CLOUD_MYSQL.split(",").map(Number);
  assert.ok(ports.length === 2 && ports.every(port => Number.isInteger(port) && port > 0 && port <= 65535) && ports[0] !== ports[1]);
  const schema = readFileSync(process.env.LOCAL_CLOUD_SCHEMA || new URL("../../../../core/migrations/managed/001_core.sql", import.meta.url), "utf8");
  const user = "root", password = process.env.LOCAL_CLOUD_MYSQL_PASSWORD;
  assert.ok(password);
  const local = async (port, creds) => {
    // MySQL container generates a fresh, self-signed server certificate on every run.
    const c = await createConnection({ host: "127.0.0.1", port, ...creds, ssl: { rejectUnauthorized: false },
      supportBigNumbers: true, bigNumberStrings: true, dateStrings: true });
    t.after(async () => { if (!c.connection._closing) await c.end(); });
    return c;
  };
  const setup = async (job, index) => {
    const port = ports[index], connection = await local(port, { user, password });
    const database = new Database({ job, cluster: index ? "b" : "a", connection, schema });
    const secret = randomUUID();
    await database.setup(secret);
    await database.setup(secret); // interruption before publication
    const client = async () => local(port, { user: job.db_user, database: job.database, password: secret });
    return { database, client };
  };
  const acme = fixtureJob("acme"), bravo = fixtureJob("bravo");
  const a = await setup(acme, 0), b = await setup(bravo, 0), destination = await setup(acme, 1);
  await a.database.serving(true);
  await b.database.serving(true);
  const left = await a.client(), right = await b.client();
  const data = "INSERT INTO blasto_core_rows(collection,row_key,seq,payload) VALUES ('jobs','same',1,?)";
  await left.query(data, ["acme"]);
  await right.query(data, ["bravo"]);
  await left.query("UPDATE blasto_workspace SET revision=revision+1 WHERE slot=1");
  await left.query("SELECT revision FROM blasto_workspace WHERE slot=1 FOR UPDATE");
  await left.query("CREATE TABLE IF NOT EXISTS pulse_meta(id INT PRIMARY KEY, revision BIGINT NOT NULL) ENGINE=InnoDB");
  await left.query("INSERT INTO pulse_meta VALUES (1,10)");
  await assert.rejects(left.query("UPDATE blasto_workspace SET serving=0"), /denied/i);
  await assert.rejects(left.query("UPDATE blasto_workspace SET seat_limit=20"), /denied/i);
  await assert.rejects(a.database.ceiling(0), /ceiling/);
  await a.database.ceiling(2);
  assert.equal(Number((await left.query("SELECT seat_limit FROM blasto_workspace"))[0][0].seat_limit), 2);
  await assert.rejects(left.query("SELECT payload FROM " + bravo.database + ".blasto_core_rows"), /denied/i);
  await assert.rejects(left.query("CREATE TABLE unauthorized(n INT)"), /denied/i);
  await assert.rejects(a.database.copyTo(destination.database), /fenced/);
  await assert.rejects(a.database.serving(false), /draining/);
  await left.end();
  await a.database.serving(false);
  await assert.rejects(a.client(), /locked/i);
  await assert.rejects(a.database.copyTo(b.database), /invalid move/);
  const proof = await a.database.copyTo(destination.database);
  assert.equal(proof.pulse_meta.count, 1);
  assert.deepEqual(await a.database.copyTo(destination.database), proof);
  await destination.database.run("UPDATE pulse_meta SET revision=9 WHERE id=1");
  await assert.rejects(a.database.copyTo(destination.database), /verification/);
  await destination.database.run("UPDATE pulse_meta SET revision=10 WHERE id=1");
  await a.database.copyTo(destination.database);
  await destination.database.serving(true);
  const moved = await destination.client();
  assert.equal(Number((await moved.query("SELECT seat_limit FROM blasto_workspace"))[0][0].seat_limit), 2);
  assert.equal((await moved.query("SELECT payload FROM blasto_core_rows"))[0][0].payload, "acme");
  assert.equal((await right.query("SELECT payload FROM blasto_core_rows"))[0][0].payload, "bravo");
  assert.equal(Number((await moved.query("SELECT revision FROM blasto_workspace"))[0][0].revision), 1);
  assert.equal(Number((await moved.query("SELECT revision FROM pulse_meta"))[0][0].revision), 10);
  await assert.rejects(a.database.copyTo(destination.database), /fenced/);
});
