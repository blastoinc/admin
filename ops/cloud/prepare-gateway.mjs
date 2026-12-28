// Build the private gateway package.
// Usage: node prepare-gateway.mjs <wrangler-cli> <packages>
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.argv.length !== 4) throw Error("expected Wrangler CLI and packages directory");
const [wrangler, packages] = process.argv.slice(2).map(s => resolve(s));
const source = fileURLToPath(new URL("./gateway/worker.js", import.meta.url));
const config = { compatibility_date: "2025-09-01", rules: [{ type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: true }] };
const temp = mkdtempSync(join(tmpdir(), "blasto-gateway-"));
try {
  writeFileSync(join(temp, "wrangler.json"), JSON.stringify({ name: "gateway", main: source, ...config }));
  const output = join(temp, "bundle");
  execFileSync(wrangler, ["deploy", "--config", join(temp, "wrangler.json"), "--dry-run", "--minify", "--outdir", output],
    { cwd: temp, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } });
  const code = readFileSync(join(output, "worker.js"), "utf8").replace(/^[ \t]*\/\/[#@]\s*sourceMappingURL=\S+[ \t]*$/gm, "");
  if (code.includes("sourceMappingURL=")) throw Error("unexpected source map");
  const programs = readdirSync(output).filter(name => name.endsWith(".wasm"));
  if (programs.length !== 1) throw Error("gateway package incomplete");
  const target = join(packages, "gateway");
  mkdirSync(packages, { recursive: true });
  mkdirSync(target);
  mkdirSync(join(target, "hyperdrive"));
  writeFileSync(join(target, "hyperdrive/worker.js"), code);
  copyFileSync(join(output, programs[0]), join(target, "hyperdrive", programs[0]));
  const manifest = { schema: "blasto.stack.package.v1", id: "gateway",
    variants: { hyperdrive: { dir: "hyperdrive", main: "worker.js", config } } };
  writeFileSync(join(target, "blasto-package.json"), JSON.stringify(manifest, null, 2) + "\n");
} finally { rmSync(temp, { recursive: true, force: true }); }
