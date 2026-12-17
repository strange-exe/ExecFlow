// Runtimes.runEach (practice checks): Python runs each case in turn through the one runner; Stop,
// or the caller's "no more", ends the batch.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunHooks, RunRequest, RunResult } from "../core/types";

const calls: RunRequest[] = [];
let answer: (req: RunRequest) => Promise<RunResult> = async () => ({ status: "ok", exitCode: 0, diagnostics: [], ms: {} });
const stop = vi.fn();

vi.mock("../runner/python-runner", () => ({
  onState: () => () => {},
  state: () => "ready",
  run: (req: RunRequest) => {
    calls.push(req);
    return answer(req);
  },
  stop: () => stop(),
  provideInput: () => {},
  warmUp: () => {},
  restart: () => {},
  check: async () => null,
  downloadShown: () => null,
  needsOnline: () => false,
}));

const { Runtimes } = await import("./run");

const REQ: RunRequest = { lang: "python", entry: "sum.py", files: [{ path: "sum.py", text: "print(input())\n" }], stdin: "", limits: { timeoutMs: 5000, outputCap: 1000 } };
const hooks: RunHooks = { onOutput: () => {}, onInputRequest: () => {}, onPhase: () => {} };
const ok: RunResult = { status: "ok", exitCode: 0, diagnostics: [], ms: {} };

beforeEach(() => {
  calls.length = 0;
  stop.mockClear();
  answer = async () => ok;
});

describe("running a Python program once per case", () => {
  it("runs each input in order, with its own stdin and arguments, and reports each result", async () => {
    const runtimes = new Runtimes();
    const seen: [number, string][] = [];
    const early = await runtimes.runEach(REQ, [{ stdin: "1\n" }, { stdin: "2\n", args: ["a b"] }], hooks, (i, r) => void seen.push([i, r.status]));
    expect(early).toBeNull();
    expect(calls.map((c) => [c.stdin, c.args])).toEqual([["1\n", undefined], ["2\n", ["a b"]]]);
    expect(seen).toEqual([[0, "ok"], [1, "ok"]]);
    expect(runtimes.running).toBeNull();
  });

  it("stops the batch on Stop, and when the caller says no more", async () => {
    const runtimes = new Runtimes();
    answer = async () => {
      if (calls.length === 1) runtimes.stop();
      return { ...ok, status: calls.length === 1 ? "stopped" : "ok" };
    };
    const seen: string[] = [];
    await runtimes.runEach(REQ, [{ stdin: "" }, { stdin: "" }, { stdin: "" }], hooks, (_, r) => void seen.push(r.status));
    expect(seen).toEqual(["stopped"]);
    expect(stop).toHaveBeenCalledTimes(1);
    answer = async () => ok;
    calls.length = 0;
    await runtimes.runEach(REQ, [{ stdin: "" }, { stdin: "" }, { stdin: "" }], hooks, () => false);
    expect(calls).toHaveLength(1);
  });
});
