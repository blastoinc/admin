import { createHash } from "node:crypto";
import { mkdirSync, chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

// Use BLASTO_BIN or blasto on PATH only; never a fixed /tmp location.
const compiler = process.env.BLASTO_BIN || "blasto";
// The gateway of Blasto Cloud has its own small program.
const programs = { "blasto/main.blasto": "generated/blasto/program.wasm", "blasto/gateway.blasto": "generated/blasto/gateway.wasm" };
const target = ["--target", "wasm32-wasip1"];
process.env.PATH = join(homedir(), ".cargo/bin") + delimiter + process.env.PATH;

// CI checks the sources and modules without a Blasto compiler.
const manifest = "generated/blasto/SHA256SUMS";
function checksums() {
  const sources = readdirSync("blasto").filter(name => name.endsWith(".blasto")).sort();
  return [...sources.map(name => "blasto/" + name), ...Object.values(programs)].map(path =>
    createHash("sha256").update(readFileSync(path)).digest("hex") + "  " + path + "\n").join("");
}

function run(...args) {
  const result = spawnSync(compiler, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (process.argv.includes("--check")) {
  if (readFileSync(manifest, "utf8") !== checksums()) {
    throw new Error("Blasto files changed. Run npm run build:blasto and commit generated/blasto.");
  }
} else if (process.argv.includes("--test-only")) {
  for (const entry of Object.keys(programs)) {
    run("test", entry);
    run("test", entry, ...target);
  }
} else {
  mkdirSync("generated/blasto", { recursive: true });
  for (const [entry, output] of Object.entries(programs)) {
    run("build", entry, ...target, "--release", "-o", output);
    chmodSync(output, 0o644);
  }
  writeFileSync(manifest, checksums());
}
