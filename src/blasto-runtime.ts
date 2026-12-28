import program from "./blasto-program.ts";
import { run } from "./wasi.ts";

export const invoke = (op: string, input = "") => run(program, op, input);
