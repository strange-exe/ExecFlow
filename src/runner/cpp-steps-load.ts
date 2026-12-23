// The rewrite for "Run with steps", as the compiler worker loads it: only with import(), the first
// time a run with steps is built, so neither this nor the C/C++ grammar is fetched for a normal Run
// (or on a first visit). The grammar and the tree-sitter runtime come from /flowchart/<dir>/, the
// files the flowchart already uses, checked (sha256, ABI) by the engine the same way.
import { FlowEngine } from "../flowchart/engine";
import { FLOWCHART_DIR, MAX_PACK_FILE_BYTES } from "../flowchart/pack";
import { readCapped } from "../flowchart/read-capped";
import { rewriteForSteps, type StepsUnit } from "./cpp-steps-rewrite";

export { mapColumn, STEPS_PRELUDE, STEPS_PRELUDE_PATH, stepsPrelude, type StepsUnit } from "./cpp-steps-rewrite";

let failedBefore = false;
const engine = new FlowEngine(async (file) => {
  const res = await fetch(`/flowchart/${FLOWCHART_DIR}/${file}`, { cache: failedBefore ? "reload" : "default" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return readCapped(res, MAX_PACK_FILE_BYTES);
});

/** The run file's rewrite (`values`: with the variables), or why there is none (kept for a bug report, never shown as an error). */
export async function rewriteUnit(lang: "c" | "cpp", text: string, values = false): Promise<StepsUnit | string> {
  try {
    await engine.prepare(lang);
  } catch (e) {
    failedBefore = true;
    return `the ${lang === "cpp" ? "C++" : "C"} grammar couldn't be loaded (${e instanceof Error ? e.message : String(e)})`;
  }
  try {
    return engine.withTree(lang, text, (root) => rewriteForSteps(root, text, lang === "cpp", values)) ?? "the file is too big, or took too long, to read for steps";
  } catch (e) {
    return `the rewrite failed (${e instanceof Error ? e.message : String(e)})`;
  }
}
