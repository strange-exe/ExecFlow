import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHooks, RunRequest, ToolDiagnostic } from "../core/types";
import type { FromCompiler, FromProgram } from "./clang-protocol";
import { TailWriter } from "./cpp-output-tail";
import { createStepsHost, STEPS_BYTES } from "./cpp-steps-trace";
import { VALUES_BYTES, type StepsValues } from "./cpp-steps-values";
import { acceptWritten, BOOT_TIMEOUT_MS, CppRunner, crashMessage, PCH_TIMEOUT_MS, STEP_TIMEOUT_MS, summarize } from "./cpp-runner";
import { UPDATE_FOR_CPP } from "./wasm-features";

/** A stand-in for a worker: records what it's sent and replies when the test says so. */
class FakeWorker {
  sent: { type: string; [k: string]: unknown }[] = [];
  terminated = false;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private listeners: Record<string, ((e: { data: unknown }) => void)[]> = {};
  addEventListener(type: string, fn: (e: { data: unknown }) => void) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener(type: string, fn: (e: { data: unknown }) => void) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  postMessage(msg: { type: string }) { this.sent.push(msg); }
  terminate() { this.terminated = true; }
  reply(data: FromCompiler | FromProgram) {
    for (const fn of [...(this.listeners.message ?? [])]) fn({ data });
    this.onmessage?.({ data });
  }
  last(type: string): unknown { return [...this.sent].reverse().find((m) => m.type === type); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** The program worker the runner handed the program to; it says "started" as the real one does. */
function running(programs: FakeWorker[]): FakeWorker {
  const worker = [...programs].reverse().find((p) => p.last("run") && !p.terminated);
  if (!worker) throw new Error("no program worker got the program");
  worker.reply({ type: "started" });
  return worker;
}

function setup(installed: boolean) {
  const compilers: FakeWorker[] = [];
  const programs: FakeWorker[] = [];
  const runner = new CppRunner(
    () => { const w = new FakeWorker(); compilers.push(w); return w as unknown as Worker; },
    () => { const w = new FakeWorker(); programs.push(w); return w as unknown as Worker; },
  );
  compilers[0].reply({ type: "pack", installed });
  return { runner, compilers, programs, compiler: () => compilers[compilers.length - 1] };
}

function hooks() {
  const out: string[] = [];
  const phases: string[] = [];
  const h: RunHooks = { onOutput: (s, t) => out.push(`${s}:${t}`), onInputRequest: () => phases.push("input"), onPhase: (p, d) => phases.push(d ? `${p}:${d}` : p) };
  return { h, out, phases };
}

const REQ: RunRequest = {
  lang: "c",
  entry: "lab/ex1.c",
  files: [
    { path: "lab/ex1.c", text: '#include <stdio.h>\nint main(void) { char s[9]; gets(s); return 0; }\n' },
    { path: "lab/ex2.c", text: "int main(void) { return 0; }\n" },
    { path: "lab/util.c", text: "int helper(void) { return 1; }\n" },
    { path: "lab/input.txt", text: "3 4\n" },
    { path: "other/x.c", text: "int x;\n" },
  ],
  stdin: "",
  limits: { timeoutMs: 15_000, outputCap: 1000 },
};

beforeEach(() => {
  vi.stubGlobal("self", globalThis); // input-channel.ts reads self.crossOriginIsolated
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a browser without WebAssembly exception handling (0.17.0)", () => {
  it("starts no compiler, offers no download, and a run says which browsers work", async () => {
    let made = 0;
    const runner = new CppRunner(() => { made++; return new FakeWorker() as unknown as Worker; }, () => new FakeWorker() as unknown as Worker, () => false);
    expect(runner.state).toBe("unsupported");
    expect(runner.error).toBe(UPDATE_FOR_CPP);
    runner.prepare();
    runner.download();
    expect(made).toBe(0);
    expect(runner.state).toBe("unsupported");
    const { h, phases } = hooks();
    const r = await runner.run(REQ, h);
    expect(r).toMatchObject({ status: "unavailable", message: UPDATE_FOR_CPP });
    expect(phases).toEqual([]);
    expect(made).toBe(0);
  });
});

describe("the C/C++ download", () => {
  it("starts when asked, once the pack is known to be missing", () => {
    const { runner, compiler } = setup(false);
    expect(runner.state).toBe("absent");
    runner.download();
    expect(runner.state).toBe("downloading");
    expect(compiler().sent.map((m) => m.type)).toEqual(["check", "download"]);
  });

  it("never fails silently: a blank reason still gives the user one (and so a Try again button)", () => {
    const { runner, compiler } = setup(false);
    runner.download();
    compiler().reply({ type: "download-failed", error: "" });
    expect(runner.state).toBe("absent");
    expect(runner.error).not.toBe("");
  });

  it("keeps the worker's own reason when there is one, and reports progress", () => {
    const { runner, compiler } = setup(false);
    const seen: string[] = [];
    runner.subscribe((s) => seen.push(`${s}:${runner.progress.loaded}`));
    runner.download();
    compiler().reply({ type: "progress", loaded: 500, total: 1000 });
    compiler().reply({ type: "download-failed", error: "clang.wasm: HTTP 503" });
    expect(runner.error).toBe("clang.wasm: HTTP 503");
    expect(seen).toEqual(["downloading:0", "downloading:500", "absent:500"]);
  });

  it("says the pack must be downloaded first instead of failing", async () => {
    const { runner } = setup(false);
    const r = await runner.run(REQ, hooks().h);
    expect(r.status).toBe("unavailable");
    expect(r.message).toMatch(/Download the C\/C\+\+ compiler first/);
  });
});

describe("a C/C++ run", () => {
  it("boots clang, builds the program's units, runs it with its folder's files and checks what it wrote", async () => {
    const { runner, compiler, programs } = setup(true);
    const { h, out, phases } = hooks();
    const done = runner.run(REQ, h);
    await tick();
    expect(compiler().last("boot")).toBeTruthy();
    compiler().reply({ type: "ready", ms: 5 });
    await tick();
    const build = compiler().last("build") as { id: number; root: string; units: { path: string }[]; files: { path: string }[] };
    expect(build.root).toBe("lab");
    expect(build.units.map((u) => u.path)).toEqual(["lab/ex1.c", "lab/util.c"]);
    expect(build.files.map((f) => f.path)).not.toContain("lab/input.txt");
    compiler().reply({ type: "step", id: build.id, step: "compile", path: "lab/ex1.c" });
    compiler().reply({ type: "unit", id: build.id, path: "lab/ex1.c", state: "ok", ms: 1, diagnostics: [] });
    compiler().reply({ type: "step", id: build.id, step: "link" });
    compiler().reply({ type: "built", id: build.id, ok: true, stage: "link", wasm: new Uint8Array([0, 97, 115, 109]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 2, reused: 0, recycle: false });
    await tick();
    const program = running(programs);
    const run = program.last("run") as { files: { path: string }[]; args: string[]; outputCap: number };
    expect(run.files.map((f) => f.path).sort()).toEqual(["ex1.c", "ex2.c", "input.txt", "util.c"]);
    expect(run.args).toEqual(["ex1"]);
    program.reply({ type: "out", stream: "stdout", text: "7\n" });
    const enc = new TextEncoder();
    program.reply({
      type: "done", exitCode: 0, truncated: false, ms: 3,
      written: [
        { path: "out.txt", bytes: enc.encode("sum=7\n") },
        { path: "../escape.txt", bytes: enc.encode("x") },
        { path: "bin.dat", bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1]) },
      ],
    });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.exitCode).toBe(0);
    expect(r.skipped).toEqual(["lab/ex2.c"]);
    expect(r.written).toEqual([{ path: "lab/out.txt", text: "sum=7\n" }]);
    expect(out).toEqual(["stdout:7\n"]);
    expect(phases).toEqual(["booting", "compiling:lab/ex1.c", "linking", "running"]);
    expect(r.diagnostics.map((d) => d.code)).toContain("gets"); // the hint, from all the program's sources
    expect(program.terminated).toBe(true);
    expect(runner.state).toBe("ready");
  });

  it("gives the program its arguments after its name: argv[0] is the file's stem, then each argument as given", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const args = ["two words", "", "$(rm -rf /)", ";", "|"];
    const done = runner.run({ ...REQ, args }, hooks().h);
    await tick();
    const b = compiler().last("build") as { id: number; options: Record<string, unknown> };
    expect(b.options).not.toHaveProperty("defines");
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0, 97, 115, 109]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 2, reused: 0, recycle: false });
    await tick();
    const program = running(programs);
    expect((program.last("run") as { args: string[] }).args).toEqual(["ex1", ...args]);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    expect((await done).status).toBe("ok");
  });

  it("keeps the program's peak memory with its 256 MB limit, and drops a figure that can't be true", async () => {
    const run = async (memoryBytes: unknown) => {
      const { runner, compiler, programs } = setup(true);
      runner.prepare();
      compiler().reply({ type: "ready", ms: 1 });
      const done = runner.run(REQ, hooks().h);
      await tick();
      const b = compiler().last("build") as { id: number };
      compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0, 97, 115, 109]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 2, reused: 0, recycle: false });
      await tick();
      running(programs).reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [], memoryBytes: memoryBytes as number });
      return (await done).memory;
    };
    expect(await run(1_179_648)).toEqual({ peakBytes: 1_179_648, limitBytes: 256 * 1024 * 1024 });
    for (const bad of [undefined, -1, 1.5, 2 ** 40, "1179648"]) expect(await run(bad), String(bad)).toBeUndefined();
  });

  it("gives hints only about the program's own files, not other programs in the workspace", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const req: RunRequest = {
      ...REQ,
      entry: "lab/main.c",
      files: [
        { path: "lab/main.c", text: '#include "util.h"\nint main(void) { return helper(); }\n' },
        { path: "lab/util.h", text: "int helper(void);\nstatic inline void line(char *s) { gets(s); }\n" },
        { path: "lab/util.c", text: '#include <stdio.h>\nint helper(void) { char c; return scanf("%c", &c); }\n' },
        { path: "lab/ex2.c", text: "void main() { }\n" }, // skipped: its own main()
        { path: "old/turbo.c", text: "#include <conio.h>\nvoid main() { clrscr(); }\n" }, // another program
      ],
    };
    const done = runner.run(req, hooks().h);
    await tick();
    const b = compiler().last("build") as { id: number; files: { path: string }[] };
    expect(b.files.map((f) => f.path)).toContain("old/turbo.c"); // still mounted, for #include "../x.h"
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 2, reused: 0, recycle: false });
    await tick();
    running(programs).reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.diagnostics.filter((d) => d.source === "hint").map((d) => [d.code, d.path])).toEqual([["gets", "lab/util.h"], ["scanf-char", "lab/util.c"]]);
  });

  it("reports a failed build with a summary and stays ready", async () => {
    const { runner, compiler } = setup(true);
    runner.prepare(); // a C/C++ file is open: clang boots before Run
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await tick();
    const build = compiler().last("build") as { id: number };
    compiler().reply({
      type: "built", id: build.id, ok: false, stage: "compile", compileMs: 1, linkMs: 0, compiled: 2, reused: 0, recycle: false,
      diagnostics: [
        { path: "lab/util.h", line: 2, unit: "utf8-byte", base: 1, severity: "error", message: "expected expression", source: "clang" },
        { path: "lab/ex1.c", line: 3, unit: "utf8-byte", base: 1, severity: "error", message: "x", source: "clang" },
      ],
    });
    const r = await done;
    expect(r.status).toBe("build-failed");
    expect(r.message).toBe("The program didn't compile: 2 errors in util.h and ex1.c.");
    expect(runner.state).toBe("ready");
  });

  it("an error only in a file the program doesn't include leaves that file out and runs the program", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await tick();
    const first = compiler().last("build") as { id: number; units: { path: string }[] };
    expect(first.units.map((u) => u.path)).toEqual(["lab/ex1.c", "lab/util.c"]);
    const helpError = { path: "lab/util.c", line: 1, unit: "utf8-byte" as const, base: 1 as const, severity: "error" as const, message: "expected unqualified-id", source: "clang" as const };
    compiler().reply({ type: "built", id: first.id, ok: false, stage: "compile", compileMs: 1, linkMs: 0, compiled: 2, reused: 0, recycle: false, diagnostics: [helpError] });
    await tick();
    const second = compiler().last("build") as { id: number; units: { path: string }[] };
    expect(second.id).not.toBe(first.id);
    expect(second.units.map((u) => u.path)).toEqual(["lab/ex1.c"]);
    compiler().reply({ type: "built", id: second.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 0, reused: 1, recycle: false });
    await tick();
    running(programs).reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.leftOut).toEqual(["lab/util.c"]);
    // The file's own error stays reported (it is still wrong), but it no longer stops the program.
    expect(r.diagnostics).toContainEqual(helpError);
  });

  it("if the program then doesn't link, the left-out file is named with the link error", async () => {
    const { runner, compiler } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await tick();
    const first = compiler().last("build") as { id: number };
    compiler().reply({
      type: "built", id: first.id, ok: false, stage: "compile", compileMs: 1, linkMs: 0, compiled: 2, reused: 0, recycle: false,
      diagnostics: [{ path: "lab/util.c", line: 1, unit: "utf8-byte", base: 1, severity: "error", message: "x", source: "clang" }],
    });
    await tick();
    const second = compiler().last("build") as { id: number };
    compiler().reply({
      type: "built", id: second.id, ok: false, stage: "link", compileMs: 1, linkMs: 1, compiled: 0, reused: 1, recycle: false,
      diagnostics: [{ path: null, line: 1, unit: "utf16", base: 0, severity: "error", message: "undefined symbol: helper", source: "wasm-ld" }],
    });
    const r = await done;
    expect(r.status).toBe("build-failed");
    expect(r.leftOut).toEqual(["lab/util.c"]);
    expect(r.message).toBe("The program didn't link: 2 errors in util.c. util.c was left out because it has errors.");
  });

  it("gives every build step its own time limit, then replaces the stuck compiler", async () => {
    vi.useFakeTimers();
    const { runner, compiler, compilers } = setup(true);
    runner.prepare(); // a C/C++ file is open: clang boots before Run
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    const first = compiler();
    const build = first.last("build") as { id: number };
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS - 1000);
    first.reply({ type: "unit", id: build.id, path: "lab/ex1.c", state: "ok", ms: 29_000, diagnostics: [] });
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS - 1000);
    expect(first.terminated).toBe(false); // 58 s in total, but no single step took 30 s
    await vi.advanceTimersByTimeAsync(2000);
    const r = await done;
    expect(r.status).toBe("timeout");
    expect(r.message).toMatch(/30 s/);
    expect(first.terminated).toBe(true);
    expect(compilers.length).toBe(2);
  });

  it("gives the one-time <bits/stdc++.h> precompile a longer limit, and the unit after it a fresh 30 s", async () => {
    // LLVM 22 took 21.9 s here for the precompile alone (2026-10-30): a slower laptop must not lose it.
    vi.useFakeTimers();
    const { runner, compiler } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    const first = compiler();
    const build = first.last("build") as { id: number };
    first.reply({ type: "step", id: build.id, step: "pch" });
    await vi.advanceTimersByTimeAsync(PCH_TIMEOUT_MS - 1000);
    expect(first.terminated).toBe(false);
    // The worker says "compile" again once the header is ready: the unit's own limit starts there.
    first.reply({ type: "step", id: build.id, step: "compile", path: "lab/ex1.c" });
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS - 1000);
    expect(first.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    const r = await done;
    expect(r.status).toBe("timeout");
    expect(r.message).toMatch(/30 s/);
  });

  it("stops a precompile stuck past its own limit, and says which step it was", async () => {
    vi.useFakeTimers();
    const { runner, compiler } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    const first = compiler();
    first.reply({ type: "step", id: (first.last("build") as { id: number }).id, step: "pch" });
    await vi.advanceTimersByTimeAsync(PCH_TIMEOUT_MS + 1000);
    const r = await done;
    expect(r.status).toBe("timeout");
    expect(r.message).toBe(`Preparing <bits/stdc++.h> took longer than ${PCH_TIMEOUT_MS / 1000} s and was stopped.`);
    expect(first.terminated).toBe(true);
  });

  it("after a failed start, a run waits for the fresh worker's pack check (and offers the download if the pack is gone)", async () => {
    const { runner, compiler, compilers } = setup(true);
    runner.prepare();
    compiler().reply({ type: "boot-failed", error: "out of memory" });
    expect(runner.state).toBe("failed");
    const done = runner.run(REQ, hooks().h);
    await tick();
    expect(compilers.length).toBe(2);
    expect(compiler().sent.map((m) => m.type)).toEqual(["check"]); // no boot before the answer
    compiler().reply({ type: "pack", installed: false }); // e.g. site data was cleared meanwhile
    const r = await done;
    expect(r.status).toBe("unavailable");
    expect(r.message).toMatch(/Download the C\/C\+\+ compiler first/);
    expect(runner.state).toBe("absent"); // so the page offers the download again
    expect(compiler().sent.map((m) => m.type)).toEqual(["check"]);
  });

  it("a replacement compiler worker that can't load at all is reported, not waited on", async () => {
    vi.useFakeTimers();
    const { runner, compiler, compilers } = setup(true);
    runner.prepare();
    compiler().reply({ type: "boot-failed", error: "x" });
    let result: Awaited<ReturnType<CppRunner["run"]>> | undefined;
    void runner.run(REQ, hooks().h).then((r) => { result = r; });
    await vi.advanceTimersByTimeAsync(0);
    for (let attempt = 0; attempt < 3; attempt++) {
      // WebKit: "Worker load was blocked by Cross-Origin-Embedder-Policy", before any reply.
      const w = compiler() as unknown as { listeners: Record<string, ((e: unknown) => void)[]> };
      w.listeners.error.forEach((fn) => fn({ preventDefault() {}, message: "Worker load was blocked" }));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(compilers.length).toBe(4);
    expect(result).toMatchObject({ status: "unavailable", message: "The C/C++ compiler couldn't start (Worker load was blocked)." });
    expect(runner.state).toBe("failed");
  });

  it("a compiler worker that dies while clang loads is reported, not waited on", async () => {
    const { runner, compiler } = setup(true);
    const done = runner.run(REQ, hooks().h);
    await tick();
    expect(compiler().last("boot")).toBeTruthy();
    const w = compiler() as unknown as { listeners: Record<string, ((e: unknown) => void)[]> };
    w.listeners.error.forEach((fn) => fn({ preventDefault() {}, message: "out of memory" }));
    const r = await done;
    expect(r).toMatchObject({ status: "unavailable", message: "The C/C++ compiler couldn't start (out of memory)." });
    expect(runner.state).toBe("failed");
    expect(compiler().terminated).toBe(true);
  });

  it("a compiler worker that never answers its boot is given up after BOOT_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    const { runner, compiler } = setup(true);
    let result: Awaited<ReturnType<CppRunner["run"]>> | undefined;
    void runner.run(REQ, hooks().h).then((r) => { result = r; });
    await vi.advanceTimersByTimeAsync(BOOT_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toMatchObject({ status: "unavailable", message: "The C/C++ compiler couldn't start (the compiler took too long to start)." });
    expect(compiler().terminated).toBe(true);
  });

  it("after a failed start with the pack still there, a run boots the fresh worker once and builds", async () => {
    const { runner, compiler } = setup(true);
    const first = runner.run(REQ, hooks().h); // no prepare(): the run itself boots clang
    await tick();
    compiler().reply({ type: "boot-failed", error: "" });
    expect((await first).status).toBe("unavailable");
    expect(runner.state).toBe("failed");
    const done = runner.run(REQ, hooks().h);
    await tick();
    expect(compiler().sent.map((m) => m.type)).toEqual(["check"]);
    compiler().reply({ type: "pack", installed: true });
    await tick();
    expect(compiler().sent.map((m) => m.type)).toEqual(["check", "boot"]);
    compiler().reply({ type: "ready", ms: 1 });
    await tick();
    const b = compiler().last("build") as { id: number };
    expect(b).toBeTruthy();
    compiler().reply({ type: "built", id: b.id, ok: false, stage: "compile", compileMs: 1, linkMs: 0, compiled: 1, reused: 0, recycle: false, diagnostics: [] });
    expect((await done).status).toBe("build-failed");
  });

  it("Stop while clang loads never compiles", async () => {
    const { runner, compiler } = setup(true);
    const done = runner.run(REQ, hooks().h);
    await tick();
    runner.stop();
    const r = await done;
    expect(r.status).toBe("stopped");
    expect(compiler().last("build")).toBeUndefined();
  });

  it("times a program out, then ends it; a crash is reported in words", async () => {
    vi.useFakeTimers();
    const { runner, compiler, programs } = setup(true);
    runner.prepare(); // a C/C++ file is open: clang boots before Run
    compiler().reply({ type: "ready", ms: 1 });
    const built = async () => {
      await vi.advanceTimersByTimeAsync(0);
      const b = compiler().last("build") as { id: number };
      compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
      await vi.advanceTimersByTimeAsync(0);
      return running(programs);
    };
    const loop = runner.run({ ...REQ, limits: { timeoutMs: 1000, outputCap: 100 } }, hooks().h);
    const p1 = await built();
    await vi.advanceTimersByTimeAsync(1100);
    const r1 = await loop;
    expect(r1.status).toBe("timeout");
    expect(p1.terminated).toBe(true);
    const crash = runner.run(REQ, hooks().h);
    const p2 = await built();
    p2.reply({ type: "done", exitCode: -1, crash: "stack overflow (infinite or very deep recursion?)", truncated: false, ms: 2, written: [] });
    const r2 = await crash;
    // One plain sentence for the log: the header already says "Crashed" (B13).
    expect(r2).toMatchObject({ status: "crashed", exitCode: null, message: "The program ran out of stack memory: a function keeps calling itself (infinite or very deep recursion)." });
    // The runtime diagnostic keeps the words the error help and Problems match.
    expect(r2.diagnostics.find((d) => d.source === "runtime")?.message).toBe("The program crashed: stack overflow (infinite or very deep recursion?)");
  });

  it("doesn't use a spare worker that failed to load, and replaces one that never starts", async () => {
    vi.useFakeTimers();
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const spare = programs[0];
    let prevented = false;
    // WebKit: "Worker load was blocked by Cross-Origin-Embedder-Policy", before any run.
    (spare as unknown as { listeners: Record<string, ((e: unknown) => void)[]> }).listeners.error.forEach((fn) => fn({ preventDefault: () => { prevented = true; } }));
    expect(prevented).toBe(true);
    const done = runner.run(REQ, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    const b = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(spare.last("run")).toBeUndefined();
    expect(spare.terminated).toBe(true);
    const silent = [...programs].reverse().find((p) => p.last("run"))!;
    await vi.advanceTimersByTimeAsync(5_000); // never says "started": replaced
    expect(silent.terminated).toBe(true);
    const next = running(programs);
    expect(next).not.toBe(silent);
    next.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    expect((await done).status).toBe("ok");
  });

  it("stops a program that floods its output at the cap", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare(); // a C/C++ file is open: clang boots before Run
    compiler().reply({ type: "ready", ms: 1 });
    const { h, out } = hooks();
    const done = runner.run({ ...REQ, limits: { timeoutMs: 5000, outputCap: 10 } }, h);
    await tick();
    const b = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
    await tick();
    running(programs).reply({ type: "out", stream: "stdout", text: "x".repeat(25) });
    const r = await done;
    expect(r.status).toBe("output-limit");
    expect(out).toEqual([`stdout:${"x".repeat(10)}`]);
  });

  it("shows what a program printed just before it hung once the timeout (or Stop) ends it", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const { h, out } = hooks();
    const done = runner.run({ ...REQ, limits: { timeoutMs: 1000, outputCap: 100 } }, h);
    await vi.advanceTimersByTimeAsync(0);
    const b = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
    await vi.advanceTimersByTimeAsync(0);
    const program = running(programs);
    const sent = program.last("run") as { tail: SharedArrayBuffer | null };
    expect(sent.tail).toBeInstanceOf(SharedArrayBuffer);
    program.reply({ type: "out", stream: "stdout", text: "line 1\n" });
    // The worker's unposted batch; the program then loops forever, so it never posts it.
    const worker = new TailWriter(sent.tail!);
    worker.append("stdout", "line 2\n");
    worker.append("stdout", "x".repeat(200));
    await vi.advanceTimersByTimeAsync(1100);
    expect((await done).status).toBe("timeout");
    expect(out).toEqual(["stdout:line 1\n", `stdout:line 2\n${"x".repeat(100 - 14)}`]); // still within the cap
    // Stop reads it too; a batch the worker posted (and so cleared) isn't shown twice.
    const again = hooks();
    const stopped = runner.run(REQ, again.h);
    await vi.advanceTimersByTimeAsync(0);
    const b2 = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b2.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
    await vi.advanceTimersByTimeAsync(0);
    const p2 = running(programs);
    const w2 = new TailWriter((p2.last("run") as { tail: SharedArrayBuffer }).tail);
    w2.append("stderr", "posted\n");
    w2.clear();
    p2.reply({ type: "out", stream: "stderr", text: "posted\n" });
    w2.append("stdout", "pending\n");
    runner.stop();
    expect((await stopped).status).toBe("stopped");
    expect(again.out).toEqual(["stderr:posted\n", "stdout:pending\n"]);
  });

  it("reports the worker's own byte cap as the output limit, not as exit code -1", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const done = runner.run(REQ, hooks().h);
    await tick();
    const b = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b.id, ok: true, stage: "link", wasm: new Uint8Array([0]), diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false });
    await tick();
    running(programs).reply({ type: "done", exitCode: -1, truncated: true, ms: 5, written: [] });
    const r = await done;
    expect(r).toMatchObject({ status: "output-limit", exitCode: null });
    expect(r.message).toMatch(/more than 1,000 characters/);
  });
});

describe("Run with steps (C/C++, the owner's option 1: only on request)", () => {
  const WARNING: ToolDiagnostic = { path: "lab/ex1.c", line: 1, col: 5, unit: "utf8-byte", base: 1, severity: "warning", message: "unused variable 'x'", source: "clang", code: "-Wunused-variable" };
  const PLAIN_WASM = new Uint8Array([0, 97, 115, 109, 1]);
  const STEPS_WASM = new Uint8Array([0, 97, 115, 109, 2]);
  const CODES = [{ name: "main", line: 2 }, { name: "helper", line: 9, untraced: true }];
  const ok = (id: number, wasm: Uint8Array, extra: Partial<Extract<FromCompiler, { type: "built" }>> = {}): FromCompiler =>
    ({ type: "built", id, ok: true, stage: "link", wasm, diagnostics: [], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false, ...extra });
  const builds = (w: FakeWorker) => w.sent.filter((m) => m.type === "build") as unknown as { id: number; steps?: true }[];
  // REQ without gets(), so the only diagnostics are the build's own (no hint).
  const REQ_STEPS: RunRequest = { ...REQ, files: REQ.files.map((f) => (f.path === "lab/ex1.c" ? { ...f, text: "#include <stdio.h>\nint main(void) { return 0; }\n" } : f)) };

  async function ready() {
    const s = setup(true);
    s.runner.prepare();
    s.compiler().reply({ type: "ready", ms: 1 });
    return s;
  }

  it("a normal Run is built and run exactly as before: one build, no steps in either message", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const done = runner.run(REQ_STEPS, hooks().h);
    await tick();
    const [b] = builds(compiler());
    expect(Object.keys(b).sort()).toEqual(["files", "id", "options", "root", "type", "units"]);
    compiler().reply(ok(b.id, PLAIN_WASM, { diagnostics: [WARNING] }));
    await tick();
    const program = running(programs);
    const run = program.last("run") as Record<string, unknown>;
    expect(Object.keys(run).sort()).toEqual(["args", "files", "input", "outputCap", "stdin", "tail", "type", "wasm"]);
    expect(run.wasm).toBe(PLAIN_WASM);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(builds(compiler())).toHaveLength(1);
    expect(r.trace).toBeUndefined();
    expect(r.stepsUnavailable).toBeUndefined();
    expect(r.diagnostics).toEqual([WARNING]);
  });

  it("builds plain first: with errors it stops there, showing them exactly as Run does", async () => {
    const { runner, compiler } = await ready();
    const error: ToolDiagnostic = { ...WARNING, severity: "error", message: "expected ';'", code: undefined };
    const run = async (steps: boolean) => {
      const done = runner.run({ ...REQ_STEPS, entry: "lab/ex2.c", steps }, hooks().h);
      await tick();
      const b = builds(compiler()).at(-1)!;
      expect(b.steps).toBeUndefined();
      compiler().reply({ type: "built", id: b.id, ok: false, stage: "compile", diagnostics: [{ ...error, path: "lab/ex2.c" }], compileMs: 1, linkMs: 0, compiled: 1, reused: 0, recycle: false });
      return done;
    };
    const plain = await run(false);
    const withSteps = await run(true);
    expect({ ...withSteps, ms: {} }).toEqual({ ...plain, ms: {} });
    expect(withSteps.status).toBe("build-failed");
    expect(builds(compiler())).toHaveLength(2); // one per run: no build with steps after errors
  });

  it("then builds with steps, runs that program with the trace host, and reads the trace from the shared buffer", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const { h, phases } = hooks();
    const done = runner.run({ ...REQ_STEPS, steps: true }, h);
    await tick();
    const [plain] = builds(compiler());
    expect(plain.steps).toBeUndefined();
    compiler().reply(ok(plain.id, PLAIN_WASM, { diagnostics: [WARNING] }));
    await tick();
    const [, traced] = builds(compiler());
    expect(traced.steps).toBe(true);
    expect((traced as unknown as { units: unknown }).units).toEqual((plain as unknown as { units: unknown }).units);
    compiler().reply(ok(traced.id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
    await tick();
    const program = running(programs);
    const run = program.last("run") as { wasm: Uint8Array; steps: { buffer: SharedArrayBuffer; codes: number; untraced: number[]; lines: number } };
    expect(run.wasm).toBe(STEPS_WASM);
    expect(run.steps).toMatchObject({ codes: 2, untraced: [1], lines: 12 });
    expect(run.steps.buffer).toBeInstanceOf(SharedArrayBuffer);
    // The program worker's side: the host writes the events into the page's buffer.
    const host = createStepsHost(run.steps.buffer, run.steps);
    host.enter(0);
    host.line(3);
    host.line(4);
    host.leave(-1);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.diagnostics).toEqual([WARNING]); // the plain build's, never the rewrite's
    expect(r.stepsUnavailable).toBeUndefined();
    expect(r.trace?.codes).toEqual(CODES);
    expect(Array.from(r.trace!.calls)).toEqual([0]);
    expect(Array.from(r.trace!.events)).toEqual([0, 3, 0, 4, 0, -1]);
    expect(r.trace!.partial).toBe(false);
    expect(phases).toEqual(["running"]);
  });

  it("a replacement program worker gets fresh step and value buffers: the stuck one's late writes never reach the trace", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    vi.useFakeTimers();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    const [plain] = builds(compiler());
    compiler().reply(ok(plain.id, PLAIN_WASM));
    await vi.advanceTimersByTimeAsync(0);
    const [, traced] = builds(compiler());
    const values: StepsValues = { vars: [[{ name: "n", flags: 0 }], []], rows: [[], []] };
    compiler().reply(ok(traced.id, STEPS_WASM, { steps: { codes: CODES, lines: 12, values } }));
    await vi.advanceTimersByTimeAsync(0);
    type Run = { steps: { buffer: SharedArrayBuffer; codes: number; untraced: number[]; lines: number; values?: { buffer: SharedArrayBuffer } } };
    const stuck = [...programs].reverse().find((p) => p.last("run"))!; // never says "started"
    const first = (stuck.last("run") as Run).steps;
    // The first worker loaded and began tracing, but its "started" never arrived in time.
    const stale = createStepsHost(first.buffer, first);
    stale.enter(0);
    stale.line(7);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(stuck.terminated).toBe(true);
    const next = running(programs);
    expect(next).not.toBe(stuck);
    const second = (next.last("run") as Run).steps;
    expect(second.buffer).not.toBe(first.buffer);
    expect(first.values?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(second.values?.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(second.values!.buffer).not.toBe(first.values!.buffer);
    const host = createStepsHost(second.buffer, second);
    host.enter(0);
    host.line(3);
    stale.line(8); // the old worker, not yet gone, keeps writing into its own buffer
    host.leave(-1);
    next.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    vi.useRealTimers();
    expect(r.status).toBe("ok");
    expect(Array.from(r.trace!.events)).toEqual([0, 3, 0, -1]);
  });

  it("without cross-origin isolation, the worker's own buffer comes back with \"done\"", async () => {
    vi.stubGlobal("crossOriginIsolated", false);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    compiler().reply(ok(builds(compiler())[1].id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
    await tick();
    const program = running(programs);
    const run = program.last("run") as { steps: { buffer: null; codes: number; untraced: number[]; lines: number } };
    expect(run.steps.buffer).toBeNull();
    const own = new ArrayBuffer(STEPS_BYTES);
    const host = createStepsHost(own, run.steps);
    host.enter(0);
    host.line(5);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [], steps: own });
    const r = await done;
    expect(Array.from(r.trace!.events)).toEqual([0, 5]);
  });

  it("a build with steps that fails runs the plain program, says steps aren't available, and keeps the reason", async () => {
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM, { diagnostics: [WARNING] }));
    await tick();
    const traced = builds(compiler())[1];
    compiler().reply({ type: "built", id: traced.id, ok: false, stage: "compile", diagnostics: [], compileMs: 1, linkMs: 0, compiled: 1, reused: 0, recycle: false, stepsError: "the build with steps failed: lab/ex1.c:3:9: use of undeclared identifier '__ce_l'" });
    await tick();
    const program = running(programs);
    const run = program.last("run") as Record<string, unknown>;
    expect(run.wasm).toBe(PLAIN_WASM);
    expect("steps" in run).toBe(false);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.trace).toBeUndefined();
    expect(r.stepsUnavailable).toBe("the build with steps failed: lab/ex1.c:3:9: use of undeclared identifier '__ce_l'");
    expect(r.diagnostics).toEqual([WARNING]); // nothing about __ce_l reaches the user
    expect(r.message).toBeUndefined();
  });

  it("a step map that doesn't check out is treated as a failed build with steps", async () => {
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    compiler().reply(ok(builds(compiler())[1].id, STEPS_WASM, { steps: { codes: "main" as never, lines: Number.NaN } }));
    await tick();
    const program = running(programs);
    expect((program.last("run") as { wasm: Uint8Array }).wasm).toBe(PLAIN_WASM);
    program.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.trace).toBeUndefined();
    expect(r.stepsUnavailable).toMatch(/step map/);
  });

  it("a run with steps that times out says it is slower, suggests a smaller input, and keeps the partial trace", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, limits: { timeoutMs: 1000, outputCap: 100 } }, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await vi.advanceTimersByTimeAsync(0);
    compiler().reply(ok(builds(compiler())[1].id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
    await vi.advanceTimersByTimeAsync(0);
    const program = running(programs);
    const run = program.last("run") as { steps: { buffer: SharedArrayBuffer; codes: number; untraced: number[]; lines: number } };
    const host = createStepsHost(run.steps.buffer, run.steps);
    host.enter(0);
    for (let i = 0; i < 100; i++) host.line(3 + (i % 2));
    await vi.advanceTimersByTimeAsync(1100);
    const r = await done;
    expect(r.status).toBe("timeout");
    expect(program.terminated).toBe(true);
    expect(r.message).toBe("The program ran for longer than 1 s with steps on and was stopped (time spent waiting for input doesn't count). A run with steps is slower than Run: try a smaller input. The steps up to there are shown.");
    expect(r.trace!.events.length).toBe(200);
  });

  it("Stop during a run with steps keeps the steps taken so far", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    compiler().reply(ok(builds(compiler())[1].id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
    await tick();
    const program = running(programs);
    const run = program.last("run") as { steps: { buffer: SharedArrayBuffer; codes: number; untraced: number[]; lines: number } };
    const host = createStepsHost(run.steps.buffer, run.steps);
    host.enter(0);
    host.line(7);
    runner.stop();
    const r = await done;
    expect(r.status).toBe("stopped");
    expect(Array.from(r.trace!.events)).toEqual([0, 7]);
  });

  it("Stop during the build with steps stops the run (and replaces the busy compiler)", async () => {
    const { runner, compiler, compilers } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    expect(builds(compiler())).toHaveLength(2);
    const busy = compiler();
    runner.stop();
    const r = await done;
    expect(r.status).toBe("stopped");
    expect(busy.terminated).toBe(true);
    expect(compilers.length).toBe(2);
  });

  // ---- with values (asked for on its own, off by default) ----
  const VALUES: StepsValues = { vars: [[{ name: "n", flags: 0 }], []], rows: [[3, 1, 0, 0, 4, 1, 0, 0], []] };
  type RunSteps = { buffer: SharedArrayBuffer | null; codes: number; untraced: number[]; lines: number; values?: { buffer: SharedArrayBuffer | null; map: StepsValues } };
  /** The program worker's side of a run with values: n = 5 at line 3, 6 at line 4. */
  function program(run: RunSteps, own?: { steps: ArrayBuffer; values: ArrayBuffer }) {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const ints = new Int32Array(memory.buffer);
    const host = createStepsHost(run.buffer ?? own!.steps, run, run.values ? { buffer: run.values.buffer ?? own!.values, map: run.values.map } : undefined);
    host.bindMemory(memory);
    host.enter(0);
    ints[256] = 5;
    host.decl(0, 1024, 4, 1);
    host.line(3);
    ints[256] = 6;
    host.line(4);
    host.leave(-1);
  }

  it("steps without values: the build and the run messages are exactly as before values existed", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: false }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    const traced = builds(compiler())[1];
    expect(Object.keys(traced).sort()).toEqual(["files", "id", "options", "root", "steps", "type", "units"]);
    // A table sent anyway is dropped: a run with steps only never records values.
    compiler().reply(ok(traced.id, STEPS_WASM, { steps: { codes: CODES, lines: 12, values: VALUES } }));
    await tick();
    const p = running(programs);
    const run = p.last("run") as { steps: RunSteps };
    expect(Object.keys(run.steps).sort()).toEqual(["buffer", "codes", "lines", "untraced"]);
    program(run.steps);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.trace!.values).toBeUndefined();
    expect(r.valuesUnavailable).toBeUndefined();
  });

  it("with values: one build with steps and values, the table to the program worker, and the values read from the shared buffer", async () => {
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await tick();
    const [plain] = builds(compiler());
    expect("values" in plain).toBe(false);
    compiler().reply(ok(plain.id, PLAIN_WASM));
    await tick();
    const traced = builds(compiler())[1] as { id: number; steps?: true; values?: true };
    expect(traced.steps).toBe(true);
    expect(traced.values).toBe(true);
    compiler().reply(ok(traced.id, STEPS_WASM, { steps: { codes: CODES, lines: 12, values: VALUES } }));
    await tick();
    const p = running(programs);
    const run = p.last("run") as { wasm: Uint8Array; steps: RunSteps };
    expect(run.wasm).toBe(STEPS_WASM);
    expect(run.steps.values!.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(run.steps.values!.map).toEqual(VALUES);
    program(run.steps);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(builds(compiler())).toHaveLength(2);
    expect(r.valuesUnavailable).toBeUndefined();
    expect(r.trace!.values).toEqual({ names: ["n"], texts: ["5", "6"], deltas: Int32Array.from([0, 0, 0, 1, 0, 1]), cut: null });
  });

  it("with values, without cross-origin isolation: the worker's own records buffer comes back with \"done\"", async () => {
    vi.stubGlobal("crossOriginIsolated", false);
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    compiler().reply(ok(builds(compiler())[1].id, STEPS_WASM, { steps: { codes: CODES, lines: 12, values: VALUES } }));
    await tick();
    const p = running(programs);
    const run = p.last("run") as { steps: RunSteps };
    expect(run.steps.values!.buffer).toBeNull();
    const own = { steps: new ArrayBuffer(STEPS_BYTES), values: new ArrayBuffer(VALUES_BYTES) };
    program(run.steps, own);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [], steps: own.steps, values: own.values });
    const r = await done;
    expect(r.trace!.values!.texts).toEqual(["5", "6"]);
  });

  it("a build with values that fails (or sends a bad table) runs with steps alone, and keeps the reason", async () => {
    for (const reply of ["failed", "bad table"] as const) {
      vi.stubGlobal("crossOriginIsolated", true);
      const { runner, compiler, programs } = await ready();
      const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
      await tick();
      compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
      await tick();
      const withValues = builds(compiler())[1];
      if (reply === "failed") compiler().reply({ type: "built", id: withValues.id, ok: false, stage: "compile", diagnostics: [], compileMs: 1, linkMs: 0, compiled: 1, reused: 0, recycle: false, stepsError: "the build with steps failed: lab/ex1.c:2:20: no matching function for call to '__ce_kind'" });
      else compiler().reply(ok(withValues.id, STEPS_WASM, { steps: { codes: CODES, lines: 12, values: { vars: [[{ name: "<b>", flags: 0 }], []], rows: [[], []] } } }));
      await tick();
      // Then a build with steps only, exactly as a run with steps without values sends it.
      const stepsOnly = builds(compiler())[2];
      expect(stepsOnly, reply).toBeDefined();
      expect(Object.keys(stepsOnly).sort(), reply).toEqual(["files", "id", "options", "root", "steps", "type", "units"]);
      compiler().reply(ok(stepsOnly.id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
      await tick();
      const p = running(programs);
      const run = p.last("run") as { steps: RunSteps };
      expect("values" in run.steps, reply).toBe(false);
      program(run.steps);
      p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
      const r = await done;
      expect(r.status, reply).toBe("ok");
      expect(Array.from(r.trace!.events), reply).toEqual([0, 3, 0, 4, 0, -1]);
      expect(r.trace!.values, reply).toBeUndefined();
      expect(r.stepsUnavailable, reply).toBeUndefined();
      expect(r.valuesUnavailable, reply).toMatch(reply === "failed" ? /__ce_kind/ : /step map/);
    }
  });

  it("if steps fail too, the plain program runs, and both reasons are kept", async () => {
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    const fail = (id: number, why: string): FromCompiler => ({ type: "built", id, ok: false, stage: "compile", diagnostics: [], compileMs: 1, linkMs: 0, compiled: 1, reused: 0, recycle: false, stepsError: why });
    compiler().reply(fail(builds(compiler())[1].id, "values went wrong"));
    await tick();
    compiler().reply(fail(builds(compiler())[2].id, "steps went wrong"));
    await tick();
    const p = running(programs);
    const run = p.last("run") as Record<string, unknown>;
    expect(run.wasm).toBe(PLAIN_WASM);
    expect("steps" in run).toBe(false);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.trace).toBeUndefined();
    expect(r.valuesUnavailable).toBe("values went wrong");
    expect(r.stepsUnavailable).toBe("steps went wrong");
  });

  it("a build with values that takes too long: the compiler is replaced, and steps alone are built on the new one", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("crossOriginIsolated", true);
    const { runner, compiler, compilers, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await vi.advanceTimersByTimeAsync(0);
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await vi.advanceTimersByTimeAsync(0);
    const stuck = compiler();
    expect((builds(stuck)[1] as { values?: true }).values).toBe(true);
    await vi.advanceTimersByTimeAsync(STEP_TIMEOUT_MS + 10);
    expect(stuck.terminated).toBe(true);
    expect(compilers.length).toBe(2);
    // The new compiler: its pack check, its boot, then the build with steps only.
    compiler().reply({ type: "pack", installed: true });
    await vi.advanceTimersByTimeAsync(0);
    compiler().reply({ type: "ready", ms: 1 });
    await vi.advanceTimersByTimeAsync(0);
    const [stepsOnly] = builds(compiler());
    expect(stepsOnly.steps).toBe(true);
    expect("values" in stepsOnly).toBe(false);
    compiler().reply(ok(stepsOnly.id, STEPS_WASM, { steps: { codes: CODES, lines: 12 } }));
    await vi.advanceTimersByTimeAsync(0);
    const p = running(programs);
    program((p.last("run") as { steps: RunSteps }).steps);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    const r = await done;
    expect(r.status).toBe("ok");
    expect(r.trace!.events.length).toBe(6);
    expect(r.valuesUnavailable).toBe("the build with values took too long");
    expect(r.stepsUnavailable).toBeUndefined();
    expect(runner.state).toBe("ready");
  });

  it("Stop during the build with values stops the run", async () => {
    const { runner, compiler } = await ready();
    const done = runner.run({ ...REQ_STEPS, steps: true, values: true }, hooks().h);
    await tick();
    compiler().reply(ok(builds(compiler())[0].id, PLAIN_WASM));
    await tick();
    expect(builds(compiler())).toHaveLength(2);
    runner.stop();
    expect((await done).status).toBe("stopped");
  });

  it("values without steps ask for nothing: a normal Run", async () => {
    const { runner, compiler, programs } = await ready();
    const done = runner.run({ ...REQ_STEPS, values: true }, hooks().h);
    await tick();
    const [b] = builds(compiler());
    expect(Object.keys(b).sort()).toEqual(["files", "id", "options", "root", "type", "units"]);
    compiler().reply(ok(b.id, PLAIN_WASM));
    await tick();
    const p = running(programs);
    expect("steps" in (p.last("run") as object)).toBe(false);
    p.reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    expect((await done).trace).toBeUndefined();
    expect(builds(compiler())).toHaveLength(1);
  });
});

describe("a crash in words (B13)", () => {
  // Each crash as cpp-wasi.ts describeCrash words it, and the one sentence the log shows for it.
  const CASES: [string, string][] = [
    ["stack overflow (infinite or very deep recursion?)", "The program ran out of stack memory: a function keeps calling itself (infinite or very deep recursion)."],
    ["invalid memory access (like a segmentation fault: a bad pointer or array index)", "The program used memory it doesn't own, like a segmentation fault: often a bad pointer or an array index out of range."],
    ["aborted (abort() was called, an assert failed, or a function is defined with other parameter types than it was declared with)",
      "The program stopped itself: abort() was called, an assert failed, or a function is defined with other parameter types than it was declared with."],
    ["integer division by zero", "The program divided a whole number by zero."],
    ["integer overflow in division (INT_MIN / -1)", "The program divided INT_MIN by -1, which gives a number too big for an int."],
    ["a call through a bad function pointer", "The program called a function through a bad function pointer."],
    ["out of memory (Cannot allocate)", "The program ran out of memory (Cannot allocate)."],
    ["RuntimeError: something new", "The program stopped with an error: RuntimeError: something new."],
    // 0.17.0, C++ exceptions: with and without libc++abi's own words.
    ["uncaught exception", "The program threw an exception and no catch caught it."],
    ["uncaught exception: std::out_of_range: vector", "The program threw std::out_of_range and no catch caught it: vector."],
  ];
  it.each(CASES)("%s", (crash, sentence) => {
    expect(crashMessage(crash)).toBe(sentence);
    expect(crashMessage(crash).toLowerCase()).not.toContain("crashed");
  });
});

describe("files a program wrote", () => {
  const enc = new TextEncoder();
  it("keeps clean text files inside the program folder, at most 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ path: `out${i}.txt`, bytes: enc.encode(`${i}\n`) }));
    expect(acceptWritten("p", many)).toHaveLength(20);
    expect(acceptWritten("", [{ path: "results/r.txt", bytes: enc.encode("r\r\n") }])).toEqual([{ path: "results/r.txt", text: "r\n" }]);
  });

  it("drops anything unsafe: bad names, binary or invalid UTF-8, direction tricks, non-bytes", () => {
    expect(acceptWritten("p", [
      { path: "../x.txt", bytes: enc.encode("x") },
      { path: "a/../../x.txt", bytes: enc.encode("x") },
      { path: "con.txt", bytes: enc.encode("x") },
      { path: "bad.txt", bytes: new Uint8Array([0xff, 0xfe, 0x41]) },
      { path: "trick.txt", bytes: enc.encode(`a${String.fromCodePoint(0x202e)}b`) },
      { path: "s.txt", bytes: "not bytes" },
      null,
    ])).toEqual([]);
    expect(acceptWritten("p", "nope")).toEqual([]);
  });

  it("summarises errors by file", () => {
    const e = (path: string | null) => ({ path, line: 1, unit: "utf16" as const, base: 0 as const, severity: "error" as const, message: "m", source: "clang" as const });
    expect(summarize([e("a/x.c")])).toBe("1 error in x.c");
    expect(summarize([e("a.c"), e("b.c"), e("c.c"), e("d.c")])).toBe("4 errors in 4 files");
    expect(summarize([e(null)])).toBe("1 error");
  });
});

describe("practice checks: one build, then one run per case", () => {
  const OK_BUILD = { ok: true, stage: "link" as const, wasm: new Uint8Array([0]), diagnostics: [] as ToolDiagnostic[], compileMs: 1, linkMs: 1, compiled: 1, reused: 0, recycle: false };

  it("builds once and runs the program once per input, in order, each with its own input, arguments and output cap", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const { h, out, phases } = hooks();
    const results: [number, string][] = [];
    const done = runner.runEach({ ...REQ, limits: { timeoutMs: 5000, outputCap: 4 } }, [{ stdin: "1\n" }, { stdin: "2\n", args: ["x y"] }, { stdin: "" }], h, (i, r) => void results.push([i, r.status]));
    await tick();
    const b = compiler().last("build") as { id: number };
    compiler().reply({ type: "built", id: b.id, ...OK_BUILD });
    for (const [i, exitCode] of [[0, 0], [1, 2], [2, 0]] as const) {
      await tick();
      const program = running(programs);
      const run = program.last("run") as { stdin: string; args: string[] };
      expect(run.stdin).toBe(["1\n", "2\n", ""][i]);
      expect(run.args).toEqual(i === 1 ? ["ex1", "x y"] : ["ex1"]);
      program.reply({ type: "out", stream: "stdout", text: `case${i}` });
      program.reply({ type: "done", exitCode, truncated: false, ms: 1, written: [] });
    }
    expect(await done).toBeNull();
    expect(compiler().sent.filter((m) => m.type === "build")).toHaveLength(1);
    expect(results).toEqual([[0, "output-limit"], [1, "output-limit"], [2, "output-limit"]]);
    expect(out).toEqual(["stdout:case", "stdout:case", "stdout:case"]);
    expect(phases.filter((p) => p === "running")).toHaveLength(3);
    expect(runner.state).toBe("ready");
  });

  it("a failed build is the one result: no case runs", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const each = vi.fn();
    const done = runner.runEach(REQ, [{ stdin: "" }, { stdin: "" }], hooks().h, each);
    await tick();
    const b = compiler().last("build") as { id: number };
    compiler().reply({ ...OK_BUILD, type: "built", id: b.id, ok: false, stage: "compile", wasm: undefined, diagnostics: [{ path: "lab/ex1.c", line: 2, unit: "utf8-byte", base: 1, severity: "error", message: "x", source: "clang" }] });
    expect(await done).toMatchObject({ status: "build-failed", message: "The program didn't compile: 1 error in ex1.c." });
    expect(each).not.toHaveBeenCalled();
    expect(programs.some((p) => p.last("run"))).toBe(false);
  });

  it("Stop ends the case running and every case after it", async () => {
    const { runner, compiler, programs } = setup(true);
    runner.prepare();
    compiler().reply({ type: "ready", ms: 1 });
    const results: string[] = [];
    const done = runner.runEach(REQ, [{ stdin: "" }, { stdin: "" }, { stdin: "" }], hooks().h, (_, r) => void results.push(r.status));
    await tick();
    compiler().reply({ type: "built", id: (compiler().last("build") as { id: number }).id, ...OK_BUILD });
    await tick();
    running(programs).reply({ type: "done", exitCode: 0, truncated: false, ms: 1, written: [] });
    await tick();
    running(programs);
    runner.stop();
    expect(await done).toBeNull();
    expect(results).toEqual(["ok", "stopped"]);
    expect(programs.filter((p) => p.last("run"))).toHaveLength(2);
  });
});
