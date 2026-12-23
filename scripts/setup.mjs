// Chooses the Worker database and writes it to wrangler.jsonc. It creates no
// resources and never asks for credentials.
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";

const choices = {
  hyperdrive: {
    id: /^[0-9a-f]{32}$/i,
    main: "src/hyperdrive.ts",
    // Cached reads would hide recent writes, so caching stays off.
    create: 'wrangler hyperdrive create blasto-admin --caching-disabled --connection-string="mysql://USER:PASSWORD@HOST:3306/DATABASE"',
  },
  d1: {
    id: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    main: "src/index.ts",
    create: "wrangler d1 create blasto-admin",
  },
};
const names = Object.keys(choices);

const { values } = parseArgs({ options: {
  database: { type: "string" },
  id: { type: "string" },
  config: { type: "string" },
  locale: { type: "string" },
} });
const locale = (values.locale ?? process.env.LC_ALL ?? process.env.LANG ?? "").startsWith("es") ? "es" : "en";
const copy = JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), "utf8"));
const t = (key, params = {}) => copy["database." + key].replace(/{{(\w+)}}/g, (_, name) => params[name]);
function stop() {
  console.error(t("usage"));
  process.exit(1);
}

let { database, id } = values;
if (!database || !id) {
  const input = createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator]();
  const ask = async (prompt) => {
    process.stdout.write(prompt);
    const { value, done } = await lines.next();
    if (done) stop();
    return value.trim();
  };
  if (!database) {
    console.log(t("choose"));
    names.forEach((name, index) => console.log(`  ${index + 1}. ${name}: ${t(name)}`));
    console.log(t("native"));
    const answer = (await ask(t("prompt"))).toLowerCase() || "1";
    database = names[Number(answer) - 1] ?? answer;
  }
  if (!Object.hasOwn(choices, database)) stop();
  if (!id) {
    console.log(t("create") + "\n  " + choices[database].create);
    id = await ask(t(database + "Id"));
  }
  input.close();
}
if (!Object.hasOwn(choices, database) || !choices[database].id.test(id)) stop();

const path = values.config ?? fileURLToPath(new URL("../wrangler.jsonc", import.meta.url));
const source = readFileSync(path, "utf8");
const { config, error } = ts.parseConfigFileTextToJson(path, source);
if (error) throw Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));

config.main = choices[database].main;
config.vars = { ...config.vars, BLASTO_DATABASE: database };
const others = (list, binding) => (list ?? []).filter((item) => item.binding !== binding);
const hyperdrive = others(config.hyperdrive, "HYPERDRIVE");
const d1 = others(config.d1_databases, "DB");
if (database === "hyperdrive") {
  hyperdrive.push({ binding: "HYPERDRIVE", id });
  config.compatibility_flags = [...new Set([...(config.compatibility_flags ?? []), "nodejs_compat"])];
} else d1.push({ binding: "DB", database_name: "blasto-admin", database_id: id });
config.hyperdrive = hyperdrive.length ? hyperdrive : undefined;
config.d1_databases = d1.length ? d1 : undefined;

// Keep whole-line comments. They hold optional entries that start with a comma.
const comments = source.split(/\r?\n/).filter((line) => /^\s*\/\//.test(line));
const json = JSON.stringify(config, null, 1).slice(0, -2);
writeFileSync(path, [json, ...comments, "}", ""].join("\n"));
console.log(t("saved", { database, file: basename(path) }));
console.log(t("copied"));
