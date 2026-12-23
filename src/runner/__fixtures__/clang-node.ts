/// <reference types="node" />
// Test harness (unit tests only, never imported by the app): the vendored YoWASP clang + wasm-ld
// driven from Node the way src/workers/clang.worker.ts drives them in the browser (the same driver
// templates, the same unitArgs, start-up object and link flags), and programs run with the app's
// own WASI host (cpp-wasi.ts) plus, for a run with steps, the app's own step imports
// (cpp-steps-trace.ts). The pack is read from public/clang/ (scripts/fetch-clang.mjs).
// Differences from the worker, on purpose: no Cache Storage, no object cache, no precompiled header.
// LINK_FLAGS, INIT_SOURCE and the <bits/stdc++.h> stand-in repeat the worker's (it can't be imported:
// it is a worker script); the "same as the worker" test in cpp-steps.test.ts reads them from it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Exit as ToolExit, runLLVM, setResourceProvider, unpackTarFilesystem, type Tree } from "../../vendor/yowasp-clang/bundle.js";
import type { BuildOptions, RunTrace } from "../../core/types";
import { engine, withPack } from "../../flowchart/fixtures/harness";
import { cc1Template, CE_INCLUDE, linkArgs, linkTemplate, parseDriverJobs, PROBE, PROBES } from "../clang-jobs";
import { cleanToolOutput } from "../clang-diagnostics";
import { emptyTree, fileAt, putFile } from "../clang-tree";
import { DEFAULT_BUILD, unitArgs } from "../cpp-build";
import { rewriteForSteps, stepsPrelude, STEPS_PRELUDE_PATH, type StepsUnit } from "../cpp-steps-rewrite";
import { bindStepsImports, createStepsHost, readStepsTrace, STEPS_BYTES } from "../cpp-steps-trace";
import { VALUES_BYTES } from "../cpp-steps-values";
import { createWasi, describeCrash, Exit, importObject, OutputLimit } from "../cpp-wasi";
import { WasiFs } from "../cpp-wasi-fs";

const CLANG_DIR = join("public", "clang");
const PACK_DIR = existsSync(CLANG_DIR) ? join(CLANG_DIR, readdirSync(CLANG_DIR)[0] ?? "none") : join(CLANG_DIR, "none");
export const haveClang = existsSync(join(PACK_DIR, "manifest.json"));
/** Tests that need the compiler pack and the flowchart grammars: skipped when they are missing locally, failing in CI. */
export const withClang = (haveClang && withPack) || process.env.CI ? true : false;

export const LINK_FLAGS = ["--no-color-diagnostics", "-z", "stack-size=1048576", "--stack-first", "--max-memory=268435456"];
export const INIT_SOURCE = `#include <stdio.h>
__attribute__((constructor)) static void codeeditor_unbuffered_stdout(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
}
`;
const STDCXX_HEADER = "#pragma once\n#include <iostream>\n#include <vector>\n#include <string>\n#include <algorithm>\n#include <map>\n#include <cstdio>\n";

interface Toolchain {
  sysroot: Tree;
  common: { c: string[]; cpp: string[] };
  link: string[];
  init: Uint8Array;
}

function resource(name: string): Response {
  const manifest = JSON.parse(readFileSync(join(PACK_DIR, "manifest.json"), "utf8")) as { files: Record<string, { path: string; gzip: boolean }> };
  const spec = manifest.files[name];
  if (!spec) throw new Error(`no ${name} in the pack`);
  let bytes = readFileSync(join(PACK_DIR, spec.path));
  if (spec.gzip) bytes = gunzipSync(bytes);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": name.endsWith(".wasm") ? "application/wasm" : "application/x-tar" } });
}

function treeFor(tc: Pick<Toolchain, "sysroot">, files: [string, Uint8Array | string][] = []): Tree {
  const tree = emptyTree();
  tree.sysroot = tc.sysroot;
  putFile(tree, `${CE_INCLUDE}/bits/stdc++.h`, STDCXX_HEADER);
  for (const [path, bytes] of files) putFile(tree, path, bytes);
  return tree;
}

const dec = new TextDecoder();

async function tool(argv: string[], tree: Tree): Promise<{ ok: boolean; text: string; tree: Tree | null }> {
  let out = "";
  const sink = (bytes: Uint8Array | null) => {
    if (bytes) out += dec.decode(bytes, { stream: true });
  };
  try {
    const result = (await runLLVM(argv, tree, { stdout: sink, stderr: sink, decodeASCII: false })) as Tree;
    return { ok: true, text: cleanToolOutput(out).text, tree: result };
  } catch (e) {
    if (e instanceof ToolExit) return { ok: false, text: cleanToolOutput(out).text, tree: e.files };
    return { ok: false, text: `${cleanToolOutput(out).text}\nINTERNAL: ${e instanceof Error ? e.message : String(e)}`, tree: null };
  }
}

let booted: Promise<Toolchain> | null = null;

/** Starts clang once per test file (about 3 s). */
export function boot(): Promise<Toolchain> {
  booted ??= (async () => {
    setResourceProvider(async (name) => resource(name));
    await runLLVM(null);
    const sysroot = unpackTarFilesystem(new Uint8Array(gunzipSync(readFileSync(join(PACK_DIR, "sysroot.tar.gz")))).buffer);
    const jobs = async (args: readonly string[]) => {
      const r = await tool([...args], treeFor({ sysroot }, [[PROBE.c, "int main(void){return 0;}\n"], [PROBE.cpp, "int main(){}\n"], [PROBE.object, new Uint8Array(0)]]));
      return parseDriverJobs(r.text);
    };
    const common = { c: cc1Template(await jobs(PROBES.c), PROBE.c), cpp: cc1Template(await jobs(PROBES.cpp), PROBE.cpp) };
    const link = linkTemplate(await jobs(PROBES.link));
    const r = await tool(["clang", "-cc1", "-emit-obj", ...common.c, "-O2", "-std=gnu11", "-o", "/rt/init.o", "-x", "c", "/rt/init.c"], treeFor({ sysroot }, [["/rt/init.c", INIT_SOURCE]]));
    const init = r.tree ? fileAt(r.tree, "/rt/init.o") : null;
    if (!init) throw new Error(`init.o failed: ${r.text}`);
    return { sysroot, common, link, init };
  })();
  return booted;
}

export const langOf = (path: string): "c" | "cpp" => (/\.(cpp|cc|cxx)$/.test(path) ? "cpp" : "c");

/** The file's rewrite for a run with steps (`values`: with the variables), from the flowchart's own grammar (as the worker does). */
export async function rewrite(path: string, text: string, values = false): Promise<StepsUnit> {
  const lang = langOf(path);
  await engine().prepare(lang);
  // Without values the rewriter's own default is used, so the tests of a run with steps check that
  // a caller who doesn't ask for values never gets them.
  const unit = engine().withTree(lang, text, (root) => (values ? rewriteForSteps(root, text, lang === "cpp", true) : rewriteForSteps(root, text, lang === "cpp")));
  if (!unit) throw new Error("the file couldn't be parsed");
  return unit;
}

export interface BuildRequest {
  /** Every file of the program (paths in one folder, workspace-relative). */
  files: [string, string][];
  /** The units, entry first (default: every .c/.cpp file, in the order given). */
  units?: string[];
  options?: BuildOptions;
  /** A run with steps: the entry unit (units[0]) is rewritten and compiled with the prelude. */
  steps?: boolean;
  /** With steps: the variables' values too (the rewrite's registrations and the values prelude). */
  values?: boolean;
}

export interface Built {
  ok: boolean;
  /** clang's and wasm-ld's text. */
  text: string;
  wasm: Uint8Array | null;
  steps: StepsUnit | null;
  compileMs: number;
}

/** Compiles and links a program the worker's way (every unit fresh). */
export async function build(req: BuildRequest): Promise<Built> {
  const tc = await boot();
  const units = req.units ?? req.files.map(([p]) => p).filter((p) => /\.(c|cpp|cc|cxx)$/.test(p));
  const steps = req.steps ? await rewrite(units[0], req.files.find(([p]) => p === units[0])![1], req.values === true) : null;
  const files: [string, string][] = req.files.map(([p, t]) => [`/w/${p}`, steps && p === units[0] ? steps.text : t]);
  if (steps) files.push([STEPS_PRELUDE_PATH, stepsPrelude(req.values === true)]);
  let text = "";
  const objects: [string, Uint8Array][] = [];
  const t0 = performance.now();
  for (const [i, path] of units.entries()) {
    const lang = langOf(path);
    const args = unitArgs({ unit: { path, lang }, root: "", common: tc.common[lang], options: req.options ?? DEFAULT_BUILD, id: `u${i}`, pch: null, mount: "/w", ...(steps && i === 0 ? { prelude: STEPS_PRELUDE_PATH } : {}) });
    const r = await tool(["clang", ...args], treeFor(tc, files));
    text += r.text;
    const obj = r.ok && r.tree ? fileAt(r.tree, `/o/u${i}.o`) : null;
    if (!obj) return { ok: false, text, wasm: null, steps, compileMs: performance.now() - t0 };
    objects.push([`/o/u${i}.o`, obj]);
  }
  const compileMs = performance.now() - t0;
  const l = await tool(linkArgs(tc.link, ["/rt/init.o", ...objects.map(([p]) => p)], "/out/main.wasm", LINK_FLAGS), treeFor(tc, [["/rt/init.o", tc.init], ...objects]));
  text += l.text;
  const wasm = l.ok && l.tree ? fileAt(l.tree, "/out/main.wasm") : null;
  return { ok: !!wasm, text, wasm: wasm ? wasm.slice() : null, steps, compileMs };
}

export interface Ran {
  stdout: string;
  stderr: string;
  exit: number;
  crash?: string;
  ms: number;
  /** A run with steps: the trace as the page reads it (readStepsTrace), and the refused calls. */
  trace?: RunTrace;
  refused?: number;
  /** A run with values: the values buffer's head ([ints, pool cut, decl calls refused, value events]). */
  valuesHead?: number[];
}

/**
 * Runs a program the way c-runner.worker.ts does: the Input box's text up front, then end of input.
 * With `steps.values` (a rewrite with values) the host records the variables too.
 */
export function runWasm(wasm: Uint8Array, stdin = "", steps?: Pick<StepsUnit, "codes" | "lines" | "values"> | null, outputCap = 524_288): Ran {
  const enc = new TextEncoder();
  const decs = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  const out = { stdout: "", stderr: "" };
  let written = 0;
  const host = createWasi({
    args: ["main"],
    stdin: enc.encode(stdin && !stdin.endsWith("\n") ? stdin + "\n" : stdin),
    input: null,
    askForInput: () => {},
    flush: () => {},
    fs: new WasiFs([]),
    write(stream, bytes) {
      const take = Math.min(bytes.length, outputCap - written);
      out[stream] += decs[stream].decode(bytes.subarray(0, take), { stream: true });
      written += take;
      if (take < bytes.length) throw new OutputLimit();
    },
  });
  const module = new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>);
  const imports = importObject(module, host);
  const buffer = steps ? new ArrayBuffer(STEPS_BYTES) : null;
  const values = steps?.values ? { buffer: new ArrayBuffer(VALUES_BYTES), map: steps.values } : null;
  const stepsHost = steps && buffer ? createStepsHost(buffer, { codes: steps.codes.length, untraced: steps.codes.flatMap((c, i) => (c.untraced ? [i] : [])), lines: steps.lines }, values ?? undefined) : null;
  if (stepsHost) bindStepsImports(imports, stepsHost, values !== null);
  let exit = 0;
  let crash: string | undefined;
  const t0 = performance.now();
  try {
    const instance = new WebAssembly.Instance(module, imports);
    host.bind(instance.exports.memory as WebAssembly.Memory);
    stepsHost?.bindMemory(instance.exports.memory as WebAssembly.Memory);
    (instance.exports._start as () => void)();
  } catch (e) {
    if (e instanceof Exit) exit = e.code;
    else if (e instanceof OutputLimit) exit = -1;
    else {
      exit = -1;
      crash = describeCrash(e, out.stderr);
    }
  }
  const ms = performance.now() - t0;
  const ran: Ran = { stdout: out.stdout, stderr: out.stderr, exit, ms, ...(crash ? { crash } : {}) };
  if (steps && buffer) {
    ran.trace = readStepsTrace(buffer, steps.codes, steps.lines, values);
    ran.refused = new Int32Array(buffer, 0, 4)[3];
    if (values) ran.valuesHead = Array.from(new Int32Array(values.buffer, 0, 4));
  }
  return ran;
}

/** Per call (trace order): its code's name and its events' lines (-1 returned, -2 an exception). */
export function linesByCall(trace: RunTrace): { name: string; lines: number[] }[] {
  const out = Array.from(trace.calls, (k) => ({ name: trace.codes[k]?.name ?? "?", lines: [] as number[] }));
  for (let i = 0; i + 1 < trace.events.length; i += 2) out[trace.events[i]]?.lines.push(trace.events[i + 1]);
  return out;
}

export const example = (file: string) => readFileSync(join("src", "pages", "examples", file), "utf8");
export const exampleStdin = (id: string) => (existsSync(join("src", "pages", "examples", `${id}.stdin`)) ? readFileSync(join("src", "pages", "examples", `${id}.stdin`), "utf8") : "");
