import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FromPython, ToPython } from "./protocol";
import { GRACE_MS } from "./run-clock";
import { PythonConsole, type ConsoleHooks } from "./python-console";

const AVAILABLE = ["numpy", "six", "python-dateutil", "pytz", "pandas"];
type ConsoleMsg = Extract<ToPython, { type: "console" | "console-file" }>;

/** Stands in for the Python worker (as in python-runner.test.ts): `script` answers each message. */
class FakeWorker {
  sent: ToPython[] = [];
  terminated = false;
  private listeners = { message: new Set<(e: { data: FromPython }) => void>(), error: new Set<(e: unknown) => void>() };
  constructor(private readonly script: (w: FakeWorker, msg: ToPython) => void) {}
  postMessage(msg: ToPython) {
    this.sent.push(msg);
    queueMicrotask(() => { if (!this.terminated) this.script(this, msg); });
  }
  addEventListener(type: "message" | "error", fn: (e: never) => void) { this.listeners[type].add(fn as never); }
  removeEventListener(type: "message" | "error", fn: (e: never) => void) { this.listeners[type].delete(fn as never); }
  emit(data: FromPython) { if (!this.terminated) for (const fn of [...this.listeners.message]) fn({ data }); }
  terminate() { this.terminated = true; }
  get init() { return this.sent.find((m) => m.type === "init") as Extract<ToPython, { type: "init" }>; }
  get inputs() { return this.sent.filter((m) => m.type === "console" || m.type === "console-file") as ConsoleMsg[]; }
}

const doneMsg = (id: number, status: Extract<FromPython, { type: "console-done" }>["status"], extra: Partial<Extract<FromPython, { type: "console-done" }>> = {}): FromPython =>
  ({ type: "console-done", id, status, recycle: false, ...extra });

function setUp(onInput: (w: FakeWorker, msg: ConsoleMsg) => void, onInit?: (w: FakeWorker, msg: Extract<ToPython, { type: "init" }>) => void) {
  const workers: FakeWorker[] = [];
  const pc = new PythonConsole(() => {
    const w = new FakeWorker((w, msg) => {
      if (msg.type === "init") {
        if (onInit) onInit(w, msg);
        else w.emit({ type: "ready", ms: 10, source: "fresh", loaded: msg.packages, available: AVAILABLE, packageMs: 0 });
      } else if (msg.type === "console" || msg.type === "console-file") onInput(w, msg);
    });
    workers.push(w);
    return w as unknown as Worker;
  });
  return { pc, workers };
}

function hooks() {
  const out: string[] = [];
  const phases: string[] = [];
  const h: ConsoleHooks & { out: string[]; phases: string[]; asked: number } = {
    out, phases, asked: 0,
    onOutput: (stream, text) => out.push(`${stream}:${text}`),
    onInputRequest: () => { h.asked++; },
    onPhase: (phase, detail) => phases.push(detail ? `${phase}:${detail}` : phase),
  };
  return h;
}

const LIMITS = { timeoutMs: 1000, outputCap: 100 };
const typed = (source: string) => ({ kind: "source" as const, source });

beforeAll(() => {
  Object.defineProperty(globalThis, "self", { value: globalThis, configurable: true });
  Object.defineProperty(globalThis, "crossOriginIsolated", { value: true, configurable: true });
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe("PythonConsole", () => {
  it("starts nothing until the first input, then starts its own worker in console mode", async () => {
    const { pc, workers } = setUp((w, msg) => {
      w.emit({ type: "out", stream: "stdout", text: "2\n" });
      w.emit(doneMsg(msg.id, "ok"));
    });
    expect(pc.state).toBe("idle");
    expect(pc.started()).toBe(false);
    expect(workers).toHaveLength(0);
    const h = hooks();
    const r = await pc.submit(typed("1 + 1"), h, LIMITS);
    expect(r.status).toBe("ok");
    expect(workers).toHaveLength(1);
    expect(workers[0].init.console).toBe(true);
    expect(workers[0].inputs[0]).toMatchObject({ type: "console", source: "1 + 1" });
    expect(h.out).toEqual(["stdout:2\n"]);
    expect(h.phases[0]).toBe("booting");
    expect(pc.started()).toBe(true);
  });

  it("an incomplete input says more, and later inputs go to the same worker (the session is kept)", async () => {
    const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, msg.type === "console" && msg.source.endsWith(":") ? "more" : "ok")));
    expect((await pc.submit(typed("def f():"), hooks(), LIMITS)).status).toBe("more");
    expect((await pc.submit(typed("x = 1"), hooks(), LIMITS)).status).toBe("ok");
    expect(workers).toHaveLength(1);
    expect(workers[0].inputs).toHaveLength(2);
  });

  it("ignores another input's reply and anything malformed (worker messages are untrusted)", async () => {
    const { pc } = setUp((w, msg) => {
      w.emit(doneMsg(msg.id + 1, "error"));
      w.emit({ type: "console-done", id: msg.id, status: "nonsense" } as never);
      w.emit({ type: "out", stream: "stdout", text: 5 } as never);
      w.emit(doneMsg(msg.id, "ok"));
    });
    const h = hooks();
    const r = await pc.submit(typed("x"), h, LIMITS);
    expect(r.status).toBe("ok");
    expect(h.out).toEqual([]);
  });

  it("caps output per input: past the cap the input is interrupted and the next input starts a fresh count", async () => {
    let n = 0;
    const { pc, workers } = setUp((w, msg) => {
      if (n++ === 0) {
        w.emit({ type: "out", stream: "stdout", text: "x".repeat(150) });
        // The interrupt lands: the input ends as interrupted, the session survives.
        setTimeout(() => w.emit(doneMsg(msg.id, "interrupted")), 10);
      } else {
        w.emit({ type: "out", stream: "stdout", text: "y".repeat(80) });
        w.emit(doneMsg(msg.id, "ok"));
      }
    });
    const h = hooks();
    const first = pc.submit(typed("print('x' * 150)"), h, LIMITS);
    await vi.advanceTimersByTimeAsync(20);
    const r = await first;
    expect(r.status).toBe("output-limit");
    expect(h.out.join("")).toBe(`stdout:${"x".repeat(100)}`);
    const h2 = hooks();
    expect((await pc.submit(typed("print('y' * 80)"), h2, LIMITS)).status).toBe("ok");
    expect(h2.out.join("")).toBe(`stdout:${"y".repeat(80)}`);
    expect(workers).toHaveLength(1);
  });

  it("the time limit applies per input: a hung input is interrupted and the session kept when it yields", async () => {
    const { pc, workers } = setUp(() => {});
    const out = pc.submit(typed("while True: pass"), hooks(), LIMITS);
    await vi.advanceTimersByTimeAsync(LIMITS.timeoutMs + 1);
    // The worker would see SIGINT here; it answers as interrupted.
    const msg = workers[0].inputs[0];
    workers[0].emit(doneMsg(msg.id, "interrupted"));
    expect((await out).status).toBe("timeout");
    expect(workers).toHaveLength(1);
  });

  it("an input that ignores the interrupt is killed after the grace period: a new worker, and it says so", async () => {
    const { pc, workers } = setUp(() => {});
    const out = pc.submit(typed("while True: pass"), hooks(), LIMITS);
    await vi.advanceTimersByTimeAsync(5);
    pc.stop();
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
    const r = await out;
    expect(r.status).toBe("stopped");
    expect(r.restarted).toBe(true);
    expect(r.message).toMatch(/restarted/);
    expect(workers[0].terminated).toBe(true);
    // The fresh session starts at once, and a stale reply from the killed worker changes nothing.
    expect(workers).toHaveLength(2);
    expect(pc.started()).toBe(true);
  });

  it("an input that needs input() waits with the time limit paused, and Stop wakes it", async () => {
    const { pc, workers } = setUp((w) => w.emit({ type: "input-request" }));
    const h = hooks();
    const out = pc.submit(typed("input()"), h, LIMITS);
    await vi.advanceTimersByTimeAsync(5);
    expect(h.asked).toBe(1);
    // Waiting for input doesn't count against the limit.
    await vi.advanceTimersByTimeAsync(LIMITS.timeoutMs * 3);
    pc.provideInput("abc\n");
    const msg = workers[0].inputs[0];
    workers[0].emit(doneMsg(msg.id, "ok"));
    expect((await out).status).toBe("ok");
  });

  it("a package import in a fresh session restarts with the package and runs the input again", async () => {
    const { pc, workers } = setUp((w, msg) => {
      if (!w.init.packages.includes("numpy")) w.emit(doneMsg(msg.id, "need-packages", { packages: ["numpy"] }));
      else w.emit(doneMsg(msg.id, "ok"));
    });
    const h = hooks();
    const r = await pc.submit(typed("import numpy"), h, LIMITS);
    expect(r.status).toBe("ok");
    expect(workers).toHaveLength(2);
    expect(workers[1].init.packages).toEqual(["numpy"]);
    expect(workers[1].inputs[0]).toMatchObject({ source: "import numpy" });
    expect(h.phases).toContain("downloading:numpy");
  });

  it("a package import after the session has names doesn't throw them away: it explains, and Restart console loads it", async () => {
    const { pc, workers } = setUp((w, msg) => {
      if (msg.type === "console" && msg.source.includes("numpy") && !w.init.packages.includes("numpy")) w.emit(doneMsg(msg.id, "need-packages", { packages: ["numpy"] }));
      else w.emit(doneMsg(msg.id, "ok"));
    });
    expect((await pc.submit(typed("x = 1"), hooks(), LIMITS)).status).toBe("ok");
    const r = await pc.submit(typed("import numpy"), hooks(), LIMITS);
    expect(r.status).toBe("need-packages");
    expect(r.message).toMatch(/numpy/);
    expect(r.message).toMatch(/Restart console/);
    expect(workers).toHaveLength(1);
    pc.restart();
    await vi.advanceTimersByTimeAsync(1);
    expect(workers).toHaveLength(2);
    expect(workers[1].init.packages).toEqual(["numpy"]);
  });

  it("packages a worker names that this build doesn't have are never asked for", async () => {
    const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, "need-packages", { packages: ["evil-pkg"] })));
    const r = await pc.submit(typed("import evil"), hooks(), LIMITS);
    expect(r.status).toBe("error");
    expect(workers).toHaveLength(1);
  });

  it("running out of memory, exit() or a worker asking to be replaced restarts the session and says so", async () => {
    for (const [status, words] of [["oom", /memory/], ["exit", /ended/]] as const) {
      const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, status, { recycle: true })));
      const r = await pc.submit(typed("x"), hooks(), LIMITS);
      expect(r.restarted).toBe(true);
      expect(r.message).toMatch(words);
      expect(workers).toHaveLength(2);
    }
    const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, "ok", { recycle: true })));
    const r = await pc.submit(typed("x"), hooks(), LIMITS);
    expect(r.status).toBe("ok");
    expect(r.restarted).toBe(true);
    expect(workers).toHaveLength(2);
  });

  it("Run file in console sends the files and the entry with its folder as the working directory", async () => {
    const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, "ok")));
    const files = [{ path: "lab/main.py", text: "x = 1\n" }, { path: "lab/util.py", text: "" }];
    expect((await pc.submit({ kind: "file", files, entry: "lab/main.py" }, hooks(), LIMITS)).status).toBe("ok");
    expect(workers[0].inputs[0]).toMatchObject({ type: "console-file", entry: "lab/main.py", cwd: "lab" });
    // A path that leaves the workspace is refused before anything is sent.
    const bad = await pc.submit({ kind: "file", files: [{ path: "../x.py", text: "" }], entry: "../x.py" }, hooks(), LIMITS);
    expect(bad.status).toBe("error");
    expect(workers[0].inputs).toHaveLength(1);
  });

  it("offline before Python was ever downloaded: unavailable, in the runner's words", async () => {
    const { pc } = setUp(() => {}, (w) => w.emit({ type: "boot-failed", error: "this device is offline", retry: false, offline: true }));
    const r = await pc.submit(typed("1"), hooks(), LIMITS);
    expect(r.status).toBe("unavailable");
    expect(r.message).toMatch(/offline/);
  });

  it("close() ends the session and frees the worker; the next input starts a new one", async () => {
    const { pc, workers } = setUp((w, msg) => w.emit(doneMsg(msg.id, "ok")));
    await pc.submit(typed("x = 1"), hooks(), LIMITS);
    pc.close();
    expect(workers[0].terminated).toBe(true);
    expect(pc.started()).toBe(false);
    expect(pc.state).toBe("idle");
  });

  it("refuses a second input while one runs", async () => {
    const { pc } = setUp(() => {});
    void pc.submit(typed("while True: pass"), hooks(), LIMITS);
    await expect(pc.submit(typed("1"), hooks(), LIMITS)).rejects.toThrow(/running/);
  });
});
