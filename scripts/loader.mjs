import ts from "typescript";
import { readFile } from "node:fs/promises";
export async function resolve(specifier, context, next) {
  if (specifier === "./blasto-program.ts")
    return { url: new URL("./blasto-node.mjs", import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.endsWith(".json") && url.includes("/src/locales/")) {
    const json = await readFile(new URL(url), "utf8");
    return { format: "module", shortCircuit: true, source: "export default " + json };
  }
  if (url.endsWith(".wasm")) return { format: "module", shortCircuit: true,
    source: `import { readFileSync } from "node:fs"; export default new WebAssembly.Module(readFileSync(new URL(${JSON.stringify(url)})));` };
  if (!url.endsWith(".ts")) return next(url, context);
  const { outputText } = ts.transpileModule(
    await readFile(new URL(url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    },
  );
  return { format: "module", shortCircuit: true, source: outputText };
}
