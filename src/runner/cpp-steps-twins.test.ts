/// <reference types="node" />
// "Run with steps" for C, checked against an independent oracle: the guide pages' C examples that
// have a Python twin (the same program, src/pages/examples/<base>-c.c and <base>-py.py). The Python
// twin runs in Pyodide with the app's real trace helper; the C program is rewritten, compiled by the
// vendored clang and run with the app's step imports. On their charts, every decision must be taken
// the same number of times each way, and none may be "unsure". Both runs read the C example's input.
import { join } from "node:path";
import { loadPyodide, type PyodideAPI } from "pyodide";
import { beforeAll, describe, expect, it } from "vitest";
import { chartFile, ok } from "../flowchart/fixtures/harness";
import type { FlowChart } from "../flowchart/model";
import { traceChart } from "../flowchart/trace";
import type { RunTrace } from "../core/types";
import { build, example, exampleStdin, runWasm, withClang } from "./__fixtures__/clang-node";
import { RUNNER_PY } from "./python-helper";
import { traceFromPython } from "./run-trace";

const test = withClang ? it : it.skip;

const TWINS = ["fe-largest", "fe-fact", "fe-fib", "fe-reverse", "fe-digits", "fe-prime", "fe-evenodd", "fe-interest", "lp-for", "lp-while", "lp-do", "lp-jump",
  "lp-nested", "lp-off", "ie-if", "ie-ifelse", "ie-ladder", "ie-nested"];
// Not compared, from their text: ie-assign's Python twin is a SyntaxError on purpose (if marks = 100),
// and lp-change's C loop changes its own counter, which Python's for can't.

let py: PyodideAPI;
let stdin = new Uint8Array();

beforeAll(async () => {
  if (!withClang) return;
  py = await loadPyodide({ indexURL: join(process.cwd(), "node_modules", "pyodide") + "/" });
  py.setStdout({ batched: () => {} });
  py.setStderr({ batched: () => {} });
  py.setStdin({
    read(buffer: Uint8Array) {
      const n = Math.min(buffer.length, stdin.length);
      buffer.set(stdin.subarray(0, n));
      stdin = stdin.subarray(n);
      return n;
    },
  });
  py.runPython(RUNNER_PY);
  py.globals.get("__ce_configure")(JSON.stringify({ imports: {} }));
  py.FS.mkdirTree("/workspace");
}, 180_000);

function runPython(name: string, text: string, input: string): RunTrace {
  py.FS.writeFile(`/workspace/${name}`, text);
  stdin = new TextEncoder().encode(input);
  py.globals.get("__ce_run")(name, "", "[]", "[]", true);
  const proxy = py.globals.get("__ce_trace")();
  const trace = traceFromPython(proxy.toJs());
  proxy.destroy();
  return trace!;
}

interface Decision {
  text: string;
  Yes: number;
  No: number;
}

function decisions(chart: FlowChart, trace: RunTrace, program: boolean): { unsure: string[]; list: Decision[] } {
  const t = traceChart(chart, trace, program)!;
  expect(t, chart.name).not.toBeNull();
  const list = chart.nodes
    .filter((n) => n.kind === "decision")
    .map((n) => {
      const d: Decision = { text: n.text, Yes: 0, No: 0 };
      chart.edges.forEach((e, i) => {
        if (e.from === n.id && (e.label === "Yes" || e.label === "No")) d[e.label] += t.counts[i];
      });
      return d;
    });
  return { unsure: t.unsure.map((id) => chart.nodes[id].text), list };
}

describe("run with steps: C decision counts equal their Python twins'", () => {
  for (const base of TWINS) {
    test(base, async () => {
      // The C input, one value per line (Python reads each with input()).
      const cIn = exampleStdin(`${base}-c`);
      const pyIn = cIn.trim() ? cIn.trim().split(/\s+/).join("\n") + "\n" : "";
      const pyText = example(`${base}-py.py`);
      const pyD = decisions(ok((await chartFile("python", pyText)).charts[0]), runPython(`${base}.py`, pyText, pyIn), true);

      const cText = example(`${base}-c.c`);
      const b = await build({ files: [[`${base}.c`, cText]], steps: true });
      expect(b.ok, b.text).toBe(true);
      const r = runWasm(b.wasm!, cIn, b.steps);
      const cD = decisions(ok((await chartFile("c", cText)).charts[0]), r.trace!, false);

      expect(cD.unsure).toEqual([]);
      expect(pyD.unsure).toEqual([]);
      if (base === "lp-do") {
        // C's do-while test is Python's `if 1 <= n <= 10: break` turned round, inside `while True`.
        expect(cD.list.length).toBe(1);
        expect(pyD.list.length).toBe(2);
        expect([cD.list[0].Yes, cD.list[0].No]).toEqual([pyD.list[1].No, pyD.list[1].Yes]);
        expect(pyD.list[0].Yes).toBe(cD.list[0].Yes + cD.list[0].No);
      } else {
        expect(cD.list.map((d) => [d.Yes, d.No])).toEqual(pyD.list.map((d) => [d.Yes, d.No]));
        // fe-interest is straight-line code (no decision): its chart still ran, once.
        if (cD.list.length) expect(cD.list.some((d) => d.Yes + d.No > 0)).toBe(true);
      }
    }, 120_000);
  }
});
