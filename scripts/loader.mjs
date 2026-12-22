import ts from "typescript";
import { readFile } from "node:fs/promises";
export async function load(url, context, next) {
  if (url.endsWith(".json") && url.includes("/src/locales/")) {
    const json = await readFile(new URL(url), "utf8");
    return { format: "module", shortCircuit: true, source: "export default " + json };
  }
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
