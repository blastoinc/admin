// Build the private, patched safety gateway without changing a shared checkout.
// Usage: node prepare-gateway.mjs <local-core-safety> <wrangler-cli> <packages>
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const commit = "fa67c71052c75e128ba44fd75c26da5a03656b96";
const patch = fileURLToPath(new URL("./core-safety.patch", import.meta.url));
if (process.argv.length !== 5) throw Error("expected local safety checkout, Wrangler CLI and packages directory");
const [source, wrangler, packages] = process.argv.slice(2).map(s => resolve(s));
const temp = mkdtempSync(join(tmpdir(), "blasto-safety-"));
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };
const run = (command, args) => execFileSync(command, args, { cwd: temp, env, stdio: "inherit" });
try {
  run("git", ["-C", source, "archive", "--format=tar", "--output=" + join(temp, "base.tar"), commit]);
  run("tar", ["-xf", "base.tar"]);
  run("git", ["apply", "--check", patch]);
  run("git", ["apply", patch]);
  run(process.execPath, ["scripts/build-blasto.mjs"]);
  run(process.execPath, ["scripts/build-blasto.mjs", "--check"]);
  const output = join(temp, "bundle");
  run(wrangler, ["deploy", "--dry-run", "--minify", "--outdir", output]);
  const files = readdirSync(output);
  if (!files.includes("worker.js") || !files.some(name => name.endsWith(".wasm"))) throw Error("gateway package incomplete");
  const target = join(packages, "gateway");
  mkdirSync(packages, { recursive: true });
  mkdirSync(target);
  mkdirSync(join(target, "hyperdrive"));
  for (const name of files) {
    const file = join(output, name), dest = join(target, "hyperdrive", name);
    if (name.endsWith(".wasm")) copyFileSync(file, dest);
    if (name === "worker.js") {
      const code = readFileSync(file, "utf8").replace(/^[ \t]*\/\/[#@]\s*sourceMappingURL=\S+[ \t]*$/gm, "");
      if (code.includes("sourceMappingURL=")) throw Error("unexpected source map");
      writeFileSync(dest, code);
    }
  }
  for (const name of ["core-safety.LICENSE", "core-safety.NOTICE"])
    copyFileSync(new URL("./" + name, import.meta.url), join(target, name));
  const variant = { dir: "hyperdrive", main: "worker.js", config: { compatibility_date: "2025-09-01",
    rules: [{ type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: true }] } };
  const manifest = { schema: "blasto.stack.package.v1", id: "gateway", commit,
    patch: createHash("sha256").update(readFileSync(patch)).digest("hex"), variants: { hyperdrive: variant } };
  writeFileSync(join(target, "blasto-package.json"), JSON.stringify(manifest, null, 2) + "\n");
} finally { rmSync(temp, { recursive: true, force: true }); }
