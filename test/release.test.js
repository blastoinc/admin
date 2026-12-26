// The deploy buttons run .claude/skills/release-web/scripts/release.mjs. Cloudflare and GitHub are faked here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../.claude/skills/release-web/scripts/release.mjs", import.meta.url));
const old = "a".repeat(40), next = "b".repeat(40);
const ci = { name: "test", status: "completed", conclusion: "success", check_suite: { id: 1 } };
const button = (conclusion) => ({
  name: "deploy", status: conclusion ? "completed" : "in_progress", conclusion, check_suite: { id: 2 },
});

function release(args, { dev = old, prod = old, checks = [ci], compare = "ahead", files = [], newest = "before" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  try {
    const log = join(dir, "calls");
    writeFileSync(log, "");
    // gh answers with the first path that matches.
    writeFileSync(join(dir, "gh.json"), JSON.stringify([
      ["/check-runs", { total_count: checks.length, check_runs: checks }],
      ["/actions/runs?", { workflow_runs: [
        { path: ".github/workflows/deploy-dev.yml", check_suite_id: 2 }, { path: ".github/workflows/ci.yml", check_suite_id: 1 }] }],
      ["/compare/", { status: compare, files: files.map((filename) => ({ filename })) }],
    ]));
    writeFileSync(join(dir, "gh"), `#!${process.execPath}
const path = process.argv[3]
const [, answer] = JSON.parse(require("node:fs").readFileSync(__dirname + "/gh.json")).find(([part]) => path.includes(part)) ||
  [0, { sha: path.split("/").pop() }]
console.log(JSON.stringify(answer))
`);
    chmodSync(join(dir, "gh"), 0o755);
    writeFileSync(join(dir, "fetch.mjs"), `
import { appendFileSync } from "node:fs";
const live = { "blastoinc-dev-core-safety": ${JSON.stringify(dev)}, "blasto-core-safety": ${JSON.stringify(prod)} };
const current = {};
globalThis.fetch = async (url, init = {}) => {
  const { pathname, hostname } = new URL(url);
  if (hostname !== "api.cloudflare.com") return Response.json({ ok: true });
  const [, api, worker, kind, id] = pathname.match(/workers\\/(\\w+)\\/([^/]+)\\/(\\w+)\\/?(.*)/);
  const inherited = api === "workers" ? " from " + JSON.parse(init.body).bindings[0].version_id : "";
  if (init.method === "POST") appendFileSync(${JSON.stringify(log)}, kind + " " + worker + inherited + "\\n");
  let result;
  if (kind === "deployments" && init.method === "POST") current[worker] = JSON.parse(init.body).versions[0].version_id;
  else if (kind === "deployments") result = { deployments: [{ versions: [{ version_id: current[worker] || "before" }] }] };
  else if (init.method === "POST") result = { id: "uploaded" };
  else if (!id) result = { items: [{ id: ${JSON.stringify(newest)} }] };
  else result = { annotations: { "workers/commit_sha": live[worker] },
    resources: { script_runtime: { compatibility_date: "2025-09-01" }, bindings: [{ name: "AI", type: "ai" }] } };
  return Response.json({ success: true, result });
};
`);
    const bundle = join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "worker.js"), "export default {}");
    if (args[0] === "deploy") args = [...args, "--bundle", bundle];
    const env = { ...process.env, PATH: dir + ":" + process.env.PATH, GITHUB_ACTIONS: "true", CLOUDFLARE_API_TOKEN: "test" };
    delete env.HTTPS_PROXY;
    const run = spawnSync(process.execPath, ["--import", join(dir, "fetch.mjs"), script, ...args], { env, encoding: "utf8" });
    return { code: run.status, out: run.stdout.trim(), error: run.stderr.trim(), calls: readFileSync(log, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("production takes the commit that dev runs, and only from main", () => {
  assert.equal(release(["commit", "core-safety", "prod"], { dev: next }).out, next);
  const { code, error } = release(["commit", "core-safety", "prod"], { compare: "diverged" });
  assert.equal(code, 1);
  assert.match(error, /is not on main/);
});

test("a deploy ignores the checks of the deploy buttons themselves", () => {
  const { code, error, calls } = release(["deploy", "core-safety", "dev", "--sha", next],
    { checks: [ci, button(null), button("failure")] });
  assert.equal(code, 0, error);
  assert.equal(calls, "versions blastoinc-dev-core-safety\ndeployments blastoinc-dev-core-safety\n");
});

test("settings and secrets come from the live version, also after a rollback", () => {
  const { code, error, calls } = release(["deploy", "core-safety", "dev", "--sha", next], { newest: "rolled-back" });
  assert.equal(code, 0, error);
  assert.equal(calls, "versions blastoinc-dev-core-safety from before\ndeployments blastoinc-dev-core-safety\n");
});

test("nothing is uploaded when a check, the configuration or dev is not ready", () => {
  const args = ["deploy", "core-safety", "dev", "--sha", next];
  for (const [state, reason, target = args] of [
    [{ checks: [{ ...ci, conclusion: "failure" }] }, /is not green: test failure/],
    [{ checks: [button("success")] }, /has no CI checks/],
    [{ files: ["wrangler.toml"] }, /changed Worker configuration/],
    [{}, /to dev before prod/, ["deploy", "core-safety", "prod", "--sha", next]],
  ]) {
    const { code, error, calls } = release(target, state);
    assert.equal(code, 1);
    assert.match(error, reason);
    assert.equal(calls, "");
  }
});
