import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
register("../scripts/loader.mjs", import.meta.url);
const { localObjects, s3 } = await import("../src/adapters/object-storage.ts");
const { smtp } = await import("../src/adapters/email.ts");

const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
test("SQLite persists committed values and rolls back failed writes", {
  skip: !DatabaseSync,
}, async (t) => {
  const { sqlite } = await import("../src/adapters/storage.ts");
  const { Recovery } = await import("../src/migrations.ts");
  const root = await mkdtemp(tmpdir() + "/admin-");
  t.after(() => rm(root, {recursive:true,force:true}));
  const path = root + "/test.db";
  const db = sqlite(path);
  const recovery = new Recovery(db.storage);
  await recovery.boot();
  assert.equal(recovery.safe, false);
  const {kv, transactionSync} = db.storage;
  transactionSync(() => kv.put("a:1", {n:1}));
  assert.throws(() => transactionSync(() => {
    kv.delete("a:1");
    throw Error("abort");
  }), /abort/);
  db.close();
  const reopened = sqlite(path);
  assert.deepEqual(reopened.storage.kv.list({prefix:"a:"}), [["a:1",{n:1}]]);
  reopened.close();
});

test("an alert delivered after its session closed is sent once", { skip: !DatabaseSync }, async (t) => {
  const { sessions, sqlite } = await import("../src/adapters/storage.ts");
  const { handle } = await import("../src/app.ts");
  const root = await mkdtemp(tmpdir() + "/admin-");
  t.after(() => rm(root, { recursive: true, force: true }));
  // Like PostgreSQL, opens a working copy for each session and closes it afterwards.
  const { run } = sessions({
    async run(work) {
      const db = sqlite(root + "/test.db");
      try {
        return await work(db.storage, async () => {});
      } finally {
        db.close();
      }
    },
  });
  const tasks = [];
  let sent = 0, refuse;
  const env = { EMAIL_FROM: "admin@example.org", EMAIL: { send: () => {
    sent++;
    return new Promise((_, fail) => { refuse = fail; });
  } } };
  const join = async () => {
    const response = await run((storage, kv, gate) => handle(new Request("https://admin.example/api/v1/waitlist", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Ana", email: "ana@example.org" }),
    }), kv, env, gate, (fn) => storage.transactionSync(fn), undefined, (task) => tasks.push(task)));
    assert.equal(response.status, 200);
  };
  await join();
  await join();
  assert.equal(sent, 1);
  refuse(Error("refused"));
  await Promise.all(tasks);
  await join();
  assert.equal(sent, 1);
  await run(async (storage, kv) => {
    assert.equal([...kv.list({ prefix: "outbox:" })].length, 1);
    assert.equal([...kv.list({ prefix: "waitlist-alert:" })].length, 0);
  });
});

test("disk keys stay opaque and S3 uses signed path-style requests", async t => {
  const root = await mkdtemp(tmpdir() + "/objects-");
  t.after(() => rm(root, {recursive:true,force:true}));
  const disk = localObjects(root);
  const value = Uint8Array.of(1,2,3);
  await disk.put("../outside", value);
  assert.deepEqual([...await disk.get("../outside")], [...value]);
  await disk.delete("../outside");
  assert.equal(await disk.get("../outside"), null);
  const methods = [];
  const bucket = s3({ S3_ENDPOINT:"https://storage.example", S3_BUCKET:"demo",
    AWS_ACCESS_KEY_ID:"fixture", AWS_SECRET_ACCESS_KEY:"fixture" }, async (url, init) => {
    assert.equal(url, "https://storage.example/demo/a/b%20%21");
    assert.match(init.headers.authorization, /^AWS4-HMAC-SHA256 .*Signature=[a-f0-9]{64}$/);
    methods.push(init.method);
    return new Response(value);
  });
  await bucket.put("a/b !", value);
  assert.deepEqual(await bucket.get("a/b !"), value);
  await bucket.delete("a/b !");
  assert.deepEqual(methods, ["PUT","GET","DELETE"]);
});

test("SMTP uses implicit TLS and waits for acceptance", async () => {
  assert.throws(() => smtp({SMTP_HOST:"mail", SMTP_USER:"fixture", SMTP_PASS:"fixture", SMTP_SECURE:"false"}));
  const socket = new EventEmitter();
  const replies = [220,250,235,250,250,354,250];
  const reply = () => queueMicrotask(() => socket.emit("data", Buffer.from(replies.shift() + " OK\r\n")));
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  socket.write = () => { if (replies.length) reply(); };
  const mail = smtp({SMTP_HOST:"mail", SMTP_USER:"fixture", SMTP_PASS:"fixture"}, (...args) => {
    assert.deepEqual(args, ["mail",465,true]);
    reply();
    return socket;
  });
  await mail.send({from:"test@example.org",to:"demo@example.org",subject:"Subject",text:"Example"});
  assert.equal(replies.length,0);
});
