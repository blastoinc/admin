// The deploy page runs .claude/skills/release-web/scripts/release.mjs. Cloudflare and GitHub are faked here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../.claude/skills/release-web/scripts/release.mjs", import.meta.url));
const old = "a".repeat(40), next = "b".repeat(40);
const run = (path, conclusion = "success", id = 1) => ({
  id, name: path, path: `.github/workflows/${path}.yml`, head_branch: "main",
  status: conclusion ? "completed" : "in_progress", conclusion,
});
const ci = [run("ci"), run("dev-bundle"), run("build-admin-only-bundle")];

// "live" maps a Worker to the commit that it runs. Every other Worker runs the old one. main is at the next one.
function release(args, { live = {}, runs = ci, compare = "ahead", files = [], newest = "before", drop, unhealthy, hidden = 0, tags = {}, bundled = {}, request, env: extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-test-"));
  try {
    const log = join(dir, "calls"), output = join(dir, "output");
    writeFileSync(log, "");
    writeFileSync(output, "");
    // gh answers with the first path that matches.
    writeFileSync(join(dir, "gh.json"), JSON.stringify([
      ["/artifacts", { artifacts: [{ id: 1, name: "dev-bundle" }] }],
      ["/dispatches", { workflow_run_id: 7, html_url: "https://github.test/7" }],
      ["/actions/runs?", { total_count: runs.length, workflow_runs: runs }],
      ["/compare/", { status: compare, files: files.map((filename) => ({ filename })) }],
      ["/commits/main", { sha: next }],
    ]));
    writeFileSync(join(dir, "gh"), `#!${process.execPath}
const path = process.argv[3]
if (path.startsWith("repos/blastoinc/core/") && process.env.GH_TOKEN !== "private") throw new Error("HTTP 404")
const [, answer] = JSON.parse(require("node:fs").readFileSync(__dirname + "/gh.json")).find(([part]) => path.includes(part)) ||
  [0, { sha: path.split("/").pop() }]
console.log(JSON.stringify(answer))
`);
    chmodSync(join(dir, "gh"), 0o755);
    writeFileSync(join(dir, "fetch.mjs"), `
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";
// Waiting takes no time here.
timers.setTimeout = async () => {};
syncBuiltinESMExports();
const tags = ${JSON.stringify(tags)};
let hidden = ${hidden};
const live = ${JSON.stringify(live)};
const current = {};
const drop = ${JSON.stringify(drop)};
const unhealthy = ${JSON.stringify(unhealthy)};

globalThis.fetch = async (url, init = {}) => {
  const { pathname, hostname } = new URL(url);
  if (hostname !== "api.cloudflare.com") return Response.json({ ok: true }, {
    status: unhealthy && Object.values(current).includes("uploaded") ? 503 : 200
  });
  const [, api, worker, kind, id] = pathname.match(/workers\\/(\\w+)\\/([^/]+)\\/(\\w+)\\/?(.*)/);
  const inherited = api === "workers" ? " from " + JSON.parse(init.body).bindings[0].version_id : "";
  const files = init.body instanceof FormData ? [...init.body.values()].filter((f) => f.name && f.name !== "blob" && f.name !== "worker.js") : [];
  const modules = files.map((f) => " " + f.name + ":" + f.type).join("");
  if (init.method === "POST") appendFileSync(${JSON.stringify(log)}, kind + " " + worker + inherited + modules + "\\n");
  if (kind === "versions" && id === "uploaded" && hidden-- > 0) return Response.json({ success: false, errors: [{ code: 100146 }] }, { status: 404 });
  const tag = id !== "uploaded" ? tags.before : current[worker] === id ? tags.live : tags.uploaded;
  let result;
  if (kind === "deployments" && init.method === "POST") current[worker] = JSON.parse(init.body).versions[0].version_id;
  else if (kind === "deployments") result = { deployments: [{ versions: [{ version_id: current[worker] || "before" }] }] };
  else if (init.method === "POST") result = { id: "uploaded" };
  else if (!id) result = { items: [{ id: ${JSON.stringify(newest)} }] };
  else result = { annotations: { "workers/commit_sha": live[worker] || ${JSON.stringify(old)} },
    resources: { script_runtime: { compatibility_date: "2025-09-01", migration_tag: tag }, bindings: [
      { name: "AI", type: "ai" }, { name: "SECRET", type: "secret_text" }
    ].filter(b => id !== "uploaded" || b.type !== drop) } };
  return Response.json({ success: true, result });
};
`);
    const bundle = join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "worker.js"), "export default {}");
    for (const [name, text] of Object.entries(bundled)) writeFileSync(join(bundle, name), text);
    if (args[0] === "apply") extra = { GITHUB_JOB: "core", COMMANDS: JSON.stringify({ core: { sha: next, previous: "before" } }), ...extra };
    if (args[0] === "deploy") args = [...args, "--bundle", bundle];
    const env = { ...process.env, PATH: dir + ":" + process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main",
      GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(dir, "summary"), GH_TOKEN: "admin", DEPLOY_GITHUB_TOKEN: "private",
      CLOUDFLARE_API_TOKEN: "test", REQUEST: JSON.stringify(request), ...extra };
    delete env.HTTPS_PROXY;
    const child = spawnSync(process.execPath, ["--import", join(dir, "fetch.mjs"), script, ...args], { cwd: dir, env, encoding: "utf8" });
    const [, commands] = /^commands=(.*)$/m.exec(readFileSync(output, "utf8")) || [];
    const summary = join(dir, "summary");
    const result = join(dir, "result.json");
    return { summary: existsSync(summary) && readFileSync(summary, "utf8"),
      result: existsSync(result) && JSON.parse(readFileSync(result, "utf8")), code: child.status, out: child.stdout.trim(), error: child.stderr.trim(), calls: readFileSync(log, "utf8"),
      commands: commands && JSON.parse(commands) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// The page sends every checkbox and field.
const repos = ["admin", "core", "vibe", "bots", "pulse", "command-center", "integrations", "website"];
const check = (...names) => ({
  ...Object.fromEntries(repos.map((n) => [n, names.includes(n)])),
  skip_order: false, reviewed: "", version_id: "",
});

test("dev gets the top of main of every checked backend and says that the website has no dev site", () => {
  const { code, out, error, commands, calls } = release(["plan", "dev"],
    { request: check("admin", "core", "vibe", "bots", "pulse", "command-center", "website") });
  assert.equal(code, 0, error);
  assert.match(out, /::notice title=Website::The website has no dev site/);
  assert.deepEqual(Object.keys(commands), ["admin", "core", "vibe", "bots", "pulse", "command-center"]);
  assert.equal(commands.admin.sha, next);
  assert.equal(commands.core.sha, next);
  assert.equal(calls, "");
  assert.deepEqual(release(["plan", "dev"], { request: check("website") }).commands, {});
});

test("production defaults to main and blocks the whole plan when dev is behind", () => {
  const request = check("admin", "website");
  const stopped = release(["plan", "prod"], { request });
  assert.match(stopped.error, /to dev before prod/);
  assert.equal(stopped.commands, undefined);
  assert.equal(stopped.calls, "");
  const ready = release(["plan", "prod"], { request, live: { "blastoinc-dev-admin": next } });
  assert.equal(ready.code, 0, ready.error);
  assert.equal(ready.commands.admin.sha, next);
});

test("explicit dev-current promotes the dev commit and keeps website on main", () => {
  const dev = "c".repeat(40);
  const { code, error, commands } = release(["plan", "prod"],
    { live: { "blastoinc-dev-admin": dev }, request: { ...check("admin", "website"), ref: "dev-current" } });
  assert.equal(code, 0, error);
  assert.equal(commands.admin.sha, dev);
  assert.equal(commands.website.sha, next);
  assert.match(release(["plan", "prod"], { live: { "blastoinc-dev-admin": dev }, compare: "diverged", request: { ...check("admin"), ref: "dev-current" } }).error,
    /is not on main/);
});

test("a needed backend that is behind and not checked stops the plan", () => {
  const stopped = release(["plan", "dev"], { live: { "blastoinc-dev-admin": next }, request: check("vibe") });
  assert.equal(stopped.code, 1);
  assert.match(stopped.error, /core is not checked, but vibe needs it and dev runs aaaaaaa instead of bbbbbbb/);
  assert.doesNotMatch(stopped.error, /admin is not checked/);
  assert.equal(stopped.commands, undefined);
  const anyway = release(["plan", "dev"], { request: { ...check("core"), skip_order: true } });
  assert.equal(anyway.code, 0, anyway.error);
  assert.match(anyway.out, /Warning: admin is not checked/);
  const upToDate = release(["plan", "dev"], { live: { "blastoinc-dev-core": next }, request: check("core") });
  assert.equal(upToDate.commands.core.unchanged, true);
});

test("the plan lists every problem before anything is live", () => {
  const { code, error, calls } = release(["plan", "dev"], { files: ["wrangler.jsonc"], request: check("admin", "core") });
  assert.equal(code, 1);
  assert.match(error, /admin changed Worker configuration.*core changed Worker configuration/);
  assert.equal(calls, "");
  const reviewed = { ...check("admin", "core"), reviewed: "admin, core" };
  assert.equal(release(["plan", "dev"], { files: ["wrangler.jsonc"], request: reviewed }).commands.admin.reviewed, true);
  for (const [request, reason, env] of [
    [check(), /Nothing is checked/],
    [{ ...check("admin"), reviewed: "core" }, /not checked: core/],
    [{ ...check("admin", "core"), version_id: "x" }, /check only the backend/],
    [{ ...check("admin"), version_id: "x" }, /is not a version ID/],
    [check("core"), /secret DEPLOY_GITHUB_TOKEN/, { DEPLOY_GITHUB_TOKEN: "" }],
    [check("admin"), /secret CLOUDFLARE_API_TOKEN/, { CLOUDFLARE_API_TOKEN: "" }],
    [check("admin"), /Choose the main branch/, { GITHUB_REF: "refs/heads/other" }],
  ]) assert.match(release(["plan", "dev"], { request, env }).error, reason);
});

test("a version ID restores one backend", () => {
  const version_id = "0123abcd-0000-4000-8000-000000000000";
  assert.equal(release(["plan", "prod"], { request: { ...check("core"), version_id } }).commands.core.previous, "before");
});

test("the jobs of the workflow wait for the same backends as the script expects", () => {
  const needs = /const NEEDS = (\{[\s\S]*?\n\})/.exec(readFileSync(script, "utf8"))[1];
  const workflow = readFileSync(new URL("../.github/workflows/reusable-deploy-all-repos-cloudflare.yml", import.meta.url), "utf8");
  const jobs = [...workflow.matchAll(/^ {2}([\w-]+):\n {4}name: .*\n {4}needs: \[plan, build(?:, )?(.*)\]\n.*\['([\w-]+)'\]/gm)];
  assert.deepEqual(Object.fromEntries(jobs.map(([, name, list]) => [name, list ? list.split(", ") : []])),
    new Function(`return ${needs}`)());
  for (const [, name, , condition] of jobs) assert.equal(condition, name);
});

test("a deploy ignores the runs of the deploy page itself", () => {
  const { code, error, calls } = release(["deploy", "core", "dev", "--sha", next],
    { runs: [...ci, run("deploy-dev", null), run("deploy-production", "failure"), run("deploy-all-dev-blasto-dev", null), run("deploy-all-prod-blasto-dev", "failure")] });
  assert.equal(code, 0, error);
  assert.equal(calls, "versions blastoinc-dev-core\ndeployments blastoinc-dev-core\n");
});

test("a repeated run replaces the failed one of the same workflow", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  assert.equal(release(args, { runs: [run("ci", "success", 2), run("ci", "failure", 1)] }).code, 0);
  assert.match(release(args, { runs: [run("ci", "failure", 2), run("ci", "success", 1)] }).error, /is not green: ci failure/);
});

test("settings and secrets come from the live version, also after a rollback", () => {
  const { code, error, calls } = release(["deploy", "core", "dev", "--sha", next], { newest: "rolled-back" });
  assert.equal(code, 0, error);
  assert.equal(calls, "versions blastoinc-dev-core from before\ndeployments blastoinc-dev-core\n");
});

test("nothing is uploaded when a check, the configuration or dev is not ready", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  for (const [state, reason, target = args] of [
    [{ runs: [run("ci", "failure")] }, /is not green: ci failure/],
    [{ files: ["wrangler.toml"] }, /changed Worker configuration/],
    [{}, /to dev before prod/, ["deploy", "core", "prod", "--sha", next]],
  ]) {
    const { code, error, calls } = release(target, state);
    assert.equal(code, 1);
    assert.match(error, reason);
    assert.equal(calls, "");
  }
});

test("icons are uploaded as text, and a file of an unknown type stops the release", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  const icon = release(args, { bundled: { "bots.svg": "<svg/>", "README.md": "Wrangler" } });
  assert.equal(icon.code, 0, icon.error);
  assert.match(icon.calls, /^versions blastoinc-dev-core bots\.svg:text\/plain\n/);
  const unknown = release(args, { bundled: { "logo.png": "x" } });
  assert.equal(unknown.code, 1);
  assert.match(unknown.error, /would not be uploaded: logo\.png/);
  assert.equal(unknown.calls, "");
});

test("all builds seven pinned dev services without prior CI and skips website", () => {
  const plan = release(["plan", "dev"], { request: check(...repos), runs: [] });
  assert.equal(plan.code, 0, plan.error);
  assert.equal(Object.keys(plan.commands).length, 7);
  assert.equal(plan.commands.integrations.sha, next);
  assert.equal(plan.commands.website, undefined);
  assert.equal(plan.calls, "");
  for (const request of [{}, { dry_run: true }]) {
    const dry = release(["apply", "dev"], { request });
    assert.equal(dry.code, 0, dry.error);
    assert.equal(dry.calls, "");
    assert.equal(dry.result.result, "dry run");
  }
});

test("bad inputs and promotion mismatches stop before writes", () => {
  for (const request of [
    { services: "" }, { services: "other" }, { services: "admin,", ref: "main" },
    { services: "all", admin: true }, { ...check("admin", "core"), ref: "branch" },
    { ...check("admin"), ref: "bad ref" }, { ...check("admin"), ref: "main" },
    { ...check("website"), ref: "tag" },
  ]) {
    const stopped = release(["plan", "prod"], { request });
    assert.equal(stopped.code, 1);
    assert.equal(stopped.calls, "");
  }
});

test("a missing binding or secret blocks cutover", () => {
  for (const drop of ["ai", "secret_text"]) {
    const stopped = release(["deploy", "core", "dev", "--sha", next], { drop });
    assert.equal(stopped.code, 1);
    assert.match(stopped.error, /live bindings/);
    assert.equal(stopped.calls, "versions blastoinc-dev-core\n");
  }
});

test("a release waits until Cloudflare lists the uploaded version", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  const late = release(args, { hidden: 3 });
  assert.equal(late.code, 0, late.error);
  assert.equal(late.calls, "versions blastoinc-dev-core\ndeployments blastoinc-dev-core\n");
  const never = release(args, { hidden: 1000 });
  assert.equal(never.code, 1);
  assert.match(never.error, /versions\/uploaded: HTTP 404/);
  assert.equal(never.calls, "versions blastoinc-dev-core\n");
});

test("a version without a migration tag can go live, and gets the tag of the live one", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  const { code, error, calls } = release(args, { newest: "failed-upload", tags: { before: "v1", live: "v1" } });
  assert.equal(code, 0, error);
  assert.equal(calls, "versions blastoinc-dev-core from before\ndeployments blastoinc-dev-core\n");
});

test("another migration tag is never released", () => {
  const args = ["deploy", "core", "dev", "--sha", next];
  for (const tags of [{ before: "v1", uploaded: "v2" }, { uploaded: "v1" }]) {
    const stopped = release(args, { tags });
    assert.equal(stopped.code, 1);
    assert.match(stopped.error, /migrations/);
    assert.equal(stopped.calls, "versions blastoinc-dev-core\n");
  }
  for (const live of ["v2", undefined]) {
    const restored = release(args, { tags: { before: "v1", live } });
    assert.equal(restored.code, 1);
    assert.match(restored.error, /migration tag.*Rolled back to before/);
    assert.equal(restored.calls.split("deployments ").length, 3);
  }
});

test("failed post-cutover probes restore the previous live version", () => {
  const stopped = release(["deploy", "core", "dev", "--sha", next], { unhealthy: true });
  assert.equal(stopped.code, 1);
  assert.match(stopped.error, /Rolled back to before/);
  assert.equal(stopped.calls.split("deployments ").length, 3);
});

test("report distinguishes failed jobs, held dependencies, and the dev website", () => {
  const jobs = { plan: { result: "success", outputs: {} }, build: { result: "success" },
    admin: { result: "failure" }, core: { result: "skipped" }, website: { result: "skipped" } };
  const { code, error, summary } = release(["report", "dev"], {
    request: check("admin", "core", "website"), env: { RESULTS: JSON.stringify(jobs) },
  });
  assert.equal(code, 0, error);
  assert.match(summary, /admin .*blastoinc-dev-admin .*failed/);
  assert.match(summary, /core .*blastoinc-dev-core .*held back/);
  assert.match(summary, /website .*skipped/);
});

test("an unchanged Worker still reports HTTP checks", () => {
  const unchanged = release(["apply", "dev"], {
    request: { dry_run: false }, live: { "blastoinc-dev-core": next },
  });
  assert.equal(unchanged.code, 0, unchanged.error);
  assert.equal(unchanged.result.result, "unchanged");
  assert.match(unchanged.result.http, /openid-configuration 200/);
  assert.equal(unchanged.calls, "");
});

test("compiled bundles reject maps, source and multiple entry points", () => {
  for (const filename of ["worker.js.map", "index.ts", "rule.blasto", "second.js"]) {
    const stopped = release(["apply", "dev"], { request: { dry_run: false }, bundled: { [filename]: "x" } });
    assert.equal(stopped.code, 1);
    assert.equal(stopped.calls, "");
  }
});

test("both deploy forms default every repository and dry run to checked", () => {
  for (const env of ["dev", "prod"]) {
    const form = readFileSync(new URL(`../.github/workflows/deploy-all-${env}-blasto-dev.yml`, import.meta.url), "utf8");
    assert.match(form, /^      ref:\n        description: .*\n        type: string\n        required: true\n        default: main$/m);
    assert.doesNotMatch(form, /^      services:|inputs\.services/m);
    const checked = [...form.matchAll(/^      ([\w-]+):\n        description: .*\n        type: boolean\n        default: true$/gm)];
    assert.deepEqual(checked.map(match => match[1]), ["dry_run", ...repos]);
    for (const name of repos) assert.ok(form.includes(`inputs['${name}']`));
  }
});
