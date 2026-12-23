// CI only. Moves a local Worker from Durable Object storage to the chosen database,
// deletes the object and checks that its records and owner login survive.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const [database, id] = process.argv.slice(2);
const config = `wrangler.smoke-${database}.jsonc`, state = `.wrangler/smoke-${database}`;
const base = "http://localhost:8787";
const user = { username: "owner", password: "test password" };
let cookie = "", server;

async function api(path, body) {
  const response = await fetch(base + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(`${path} ${response.status} ${data.error}`);
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return data;
}
async function start() {
  server = spawn("npx", ["wrangler", "dev", "--config", config, "--port", "8787", "--persist-to", state],
    { stdio: "inherit", detached: true });
  for (let tries = 0; tries < 60; tries++) {
    await sleep(1000);
    if (await fetch(base).then((response) => response.ok, () => false)) return;
  }
  throw Error("Worker did not start");
}
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise((resolve) => server.once("exit", resolve));
  process.kill(-server.pid, "SIGTERM");
  await exited;
  await sleep(1000);
}

try {
  copyFileSync("wrangler.jsonc", config);
  await start();
  await api("auth/setup", user);
  await api("admin/tenants", { email: "before@example.org" });
  await stop();

  const setup = spawnSync(process.execPath, ["scripts/setup.mjs", "--config", config, "--database", database, "--id", id],
    { stdio: "inherit" });
  if (setup.status) throw Error("Setup failed");
  await start();
  await api("auth/login", user);
  await api("admin/tenants", { email: "after@example.org" });
  await stop();

  rmSync(state + "/v3/do", { recursive: true });
  await start();
  await api("auth/login", user);
  const { tenants } = await api("admin/tenants");
  const emails = tenants.map((tenant) => tenant.email).sort().join();
  if (emails !== "after@example.org,before@example.org") throw Error("Records lost: " + emails);
  const health = await api("health");
  if (health.safe_mode || !health.last_known_good_snapshot) throw Error("Unhealthy after restore");
  console.log(`${database} kept all records without the Durable Object`);
} finally {
  await stop();
  rmSync(config, { force: true });
}
