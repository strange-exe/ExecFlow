/// <reference types="node" />
// Save as PDF's flowcharts: how each chart is fitted to the page (whole, scaled down to the floor;
// then cut into page-high bands between rows of boxes; or, too wide to read, its steps as text),
// how the charts of a file are asked of the flowchart worker (one request per function, the entry
// point first, every failure a sentence, a language whose tools failed asked no more), and the
// print DOM built from the export's SVG with text nodes only.
import { describe, expect, it } from "vitest";
import { chartMissing, type ChartMissing } from "../core/print";
import type { FlowchartResult } from "./client";
import { printColors, type ExportLook } from "./export";
import { layoutChart, type Layout } from "./layout";
import type { FlowChart, FlowFile } from "./model";
import type { Pick } from "./pick";
import { FakeElement, fakeDocument, serialize } from "./fixtures/fake-dom";
import { chartFile, fixture, ok, withPack } from "./fixtures/harness";
import {
  chartFigures, collectCharts, cutBands, newCollect, planChart, PRINT_AREA, PRINT_CHART_CAP, SCALE_FLOOR, type FigureDocument, type FileCharts,
} from "./print-charts";

const test = withPack ? it : it.skip;
const doc = fakeDocument as unknown as FigureDocument;
const LOOK: ExportLook = { colors: printColors(), codeFont: "monospace", uiFont: "sans-serif" };

const box = (id: number, y: number, h: number) => ({ id, kind: "process" as const, x: 10, y, w: 100, h });
const layoutOf = (width: number, height: number, boxes: Layout["boxes"] = [], edges: Layout["edges"] = []): Layout => ({ width, height, boxes, edges });

/** A long main: 60 ifs one after another, far taller than a page at full size. */
const LONG_C = `int main(void) {\n    int x = 0;\n${Array.from({ length: 60 }, (_, i) => `    if (x > ${i}) x--;\n`).join("")}    return 0;\n}\n`;
/** A switch of 30 cases side by side: far wider than a page can hold at a readable size. */
const WIDE_C = `#include <stdio.h>\nint main(void) {\n    int c = 0;\n    switch (c) {\n${Array.from({ length: 30 }, (_, i) => `    case ${i}: printf("case number ${i}"); break;\n`).join("")}    }\n    return 0;\n}\n`;
const TWO_C = "int square(int x) {\n    return x * x;\n}\nint main(void) {\n    return square(2);\n}\n";

describe("fitting a chart to the page", () => {
  it("the floor keeps the boxes' 13 px words at 8 px (6 pt) or more", () => {
    expect(SCALE_FLOOR).toBeCloseTo(8 / 13, 6);
    // The page area: A4's width less the margins and the editor-colours padding; US Letter's height less the margins and a heading.
    expect(PRINT_AREA.width).toBeCloseTo((174 * 96) / 25.4, 6);
    expect(PRINT_AREA.height).toBeCloseTo((229 * 96) / 25.4, 6);
  });

  it("a chart that fits is printed whole at its own size, never enlarged", () => {
    expect(planChart(layoutOf(300, 400))).toEqual({ fit: "whole", scale: 1 });
  });

  it("a wide or tall chart is scaled down to fit one page, as far as the floor", () => {
    const wide = planChart(layoutOf(PRINT_AREA.width * 1.5, 300));
    if (wide.fit !== "whole") throw new Error(`expected whole, got ${wide.fit}`);
    expect(wide.scale).toBeCloseTo(1 / 1.5, 6);
    const tall = planChart(layoutOf(300, PRINT_AREA.height / 0.7));
    expect(tall).toEqual({ fit: "whole", scale: expect.closeTo(0.7, 6) });
    // Exactly at the floor: still whole.
    expect(planChart(layoutOf(300, PRINT_AREA.height / SCALE_FLOOR)).fit).toBe("whole");
  });

  it("taller than a page even at the floor: page-high bands at the width's scale, covering the chart once, in order", () => {
    const height = PRINT_AREA.height * 3.2;
    const plan = planChart(layoutOf(PRINT_AREA.width * 0.8, height));
    if (plan.fit !== "bands") throw new Error(`expected bands, got ${plan.fit}`);
    expect(plan.scale).toBe(1);
    expect(plan.bands[0][0]).toBe(0);
    expect(plan.bands.at(-1)![1]).toBe(height);
    for (const [i, [y0, y1]] of plan.bands.entries()) {
      expect(y1).toBeGreaterThan(y0);
      expect((y1 - y0) * plan.scale, `band ${i} fits a page`).toBeLessThanOrEqual(PRINT_AREA.height + 1e-6);
      if (i) expect(y0, "no gap, no overlap").toBe(plan.bands[i - 1][1]);
    }
    expect(plan.bands).toHaveLength(4);
    // A wider tall chart is cut at its width's scale, so its bands are longer in chart pixels.
    const wider = planChart(layoutOf(PRINT_AREA.width * 1.25, height));
    if (wider.fit !== "bands") throw new Error("expected bands");
    expect(wider.scale).toBeCloseTo(0.8, 6);
    expect(wider.bands[0][1]).toBeCloseTo(PRINT_AREA.height / 0.8, 6);
  });

  it("too wide to print at the floor: its steps as text instead", () => {
    expect(planChart(layoutOf(PRINT_AREA.width / SCALE_FLOOR + 10, 200)).fit).toBe("too-wide");
    expect(planChart(layoutOf(PRINT_AREA.width / SCALE_FLOOR + 10, PRINT_AREA.height * 5)).fit).toBe("too-wide");
  });

  it("bands are cut in the space between boxes and edge labels, never through one", () => {
    // Boxes every 100 px, 60 px tall; a label just above the third gap.
    const boxes = Array.from({ length: 20 }, (_, i) => box(i, i * 100, 60));
    const edges: Layout["edges"] = [{ from: 2, to: 3, kind: "flow", label: "Yes", points: [], labelAt: { x: 0, y: 290, anchor: "start" } }];
    const bands = cutBands(layoutOf(200, 2000, boxes, edges), 450);
    expect(bands[0][0]).toBe(0);
    expect(bands.at(-1)![1]).toBe(2000);
    for (const [, cut] of bands.slice(0, -1)) {
      for (const b of boxes) expect(cut <= b.y || cut >= b.y + b.h, `cut ${cut} misses box at ${b.y}`).toBe(true);
      expect(cut <= 280 || cut >= 293, `cut ${cut} misses the label`).toBe(true);
    }
    for (const [y0, y1] of bands) expect(y1 - y0).toBeLessThanOrEqual(450);
  });

  it("a run of boxes taller than most of a band is cut at the band's height (never an endless loop)", () => {
    const bands = cutBands(layoutOf(200, 1000, [box(0, 0, 1000)]), 300);
    expect(bands).toEqual([[0, 300], [300, 600], [600, 900], [900, 1000]]);
  });

  test("a real long function is cut into bands, each cut between rows of boxes", async () => {
    const main = ok((await chartFile("c", LONG_C)).charts[0]);
    const layout = layoutChart(main);
    const plan = planChart(layout);
    if (plan.fit !== "bands") throw new Error(`expected bands, got ${plan.fit} (${layout.width} x ${layout.height})`);
    expect(plan.bands.length).toBeGreaterThan(2);
    for (const [, cut] of plan.bands.slice(0, -1)) for (const b of layout.boxes) expect(cut <= b.y || cut >= b.y + b.h, `cut ${cut} through box ${b.id}`).toBe(true);
  });

  test("a real switch of 30 cases is too wide", async () => {
    const main = ok((await chartFile("c", WIDE_C)).charts[0]);
    expect(planChart(layoutChart(main)).fit).toBe("too-wide");
  });
});

/** A fake of the flowchart client: answers from the real engine and layout, unless `answer` says otherwise. */
function fakeClient(answer?: (language: string, pick: Pick | null, n: number) => FlowchartResult | null) {
  const asked: { language: string; pick: Pick | null }[] = [];
  return {
    asked,
    async chart(language: "c" | "cpp" | "python", source: string, pick: Pick | null = null): Promise<FlowchartResult> {
      asked.push({ language, pick });
      const forced = answer?.(language, pick, asked.length);
      if (forced) return forced;
      const file: FlowFile = await chartFile(language, source);
      const { layOutPicked } = await import("./picked");
      return { type: "charts", ...layOutPicked(file, pick) };
    },
  };
}

const names = (f: FileCharts) => f.charts.map((c) => [c.name, c.chart ? "chart" : c.missing!.why]);

describe("asking the worker for every chart of a file", () => {
  test("one request per function, the entry point first, each with its own layout", async () => {
    const client = fakeClient();
    const got = await collectCharts(newCollect(client, () => false), "lab/two.c", TWO_C);
    expect(names(got)).toEqual([["main", "chart"], ["square", "chart"]]);
    expect(client.asked).toEqual([{ language: "c", pick: null }, { language: "c", pick: { name: "square", nth: 0 } }]);
    for (const c of got.charts) expect(c.layout!.boxes.length).toBe(c.chart!.nodes.length);
    expect(got.missing).toBeUndefined();
  });

  test("Python's top level, then its functions; a syntax mistake is carried with the charts", async () => {
    const got = await collectCharts(newCollect(fakeClient(), () => false), "a.py", fixture("syntax-error.py"));
    expect(got.charts[0].name).toBe("Program");
    expect(got.syntaxError).toBeGreaterThan(0);
    // On paper the view's banner comes first, over the drawings.
    const [root] = chartFigures(got, "a.py", LOOK, doc) as unknown as FakeElement[];
    expect(textOf(root.all().find((e) => e.tagName === "p")!)).toBe(`Line ${got.syntaxError} has a mistake, so these flowcharts may be incomplete.`);
  });

  it("files the flowchart can't draw ask nothing and say why", async () => {
    const client = fakeClient();
    const ctx = newCollect(client, () => false);
    expect((await collectCharts(ctx, "notes.txt", "hello")).missing).toEqual({ why: "language" });
    expect((await collectCharts(ctx, "empty.py", "  \n\n")).missing).toEqual({ why: "empty" });
    expect(client.asked).toEqual([]);
  });

  it("a file-level answer becomes the file's sentence; a language whose tools didn't load is asked no more", async () => {
    const client = fakeClient((language) =>
      language === "c" ? { type: "load-failed", failure: { part: "grammar", reason: "missing", detail: "HTTP 404" } } : { type: "too-big", detail: "it took too long to read" },
    );
    const ctx = newCollect(client, () => false);
    expect((await collectCharts(ctx, "a.c", "int main(void) {}\n")).missing).toEqual({ why: "load-failed", language: "C" });
    expect((await collectCharts(ctx, "b.c", "int main(void) {}\n")).missing).toEqual({ why: "load-failed", language: "C" });
    expect((await collectCharts(ctx, "c.py", "x = 1\n")).missing).toEqual({ why: "file-too-big", detail: "it took too long to read" });
    expect(client.asked.map((a) => a.language), "b.c was never asked for").toEqual(["c", "python"]);
  });

  it("a download that ran out of time stops that language too; a parse that did stops only that function", async () => {
    const load = fakeClient(() => ({ type: "timeout", phase: "load" }));
    const ctx = newCollect(load, () => false);
    expect((await collectCharts(ctx, "a.cpp", "int main() {}\n")).missing).toEqual({ why: "load-failed", language: "C++" });
    expect((await collectCharts(ctx, "b.cpp", "int main() {}\n")).missing).toEqual({ why: "load-failed", language: "C++" });
    expect(load.asked).toHaveLength(1);
  });

  test("a function that times out, fails or is too big gets its sentence; the others are still drawn", async () => {
    const three = `${TWO_C}int cube(int x) {\n    return x * x * x;\n}\n`;
    const client = fakeClient((_, pick) => (pick?.name === "square" ? { type: "timeout", phase: "parse" } : pick?.name === "cube" ? { type: "failed", message: "x" } : null));
    const got = await collectCharts(newCollect(client, () => false), "a.c", three);
    expect(names(got)).toEqual([["main", "chart"], ["square", "timeout"], ["cube", "failed"]]);
    const big = `int main(void) {\n${"    {\n".repeat(45)}${"    }\n".repeat(45)}    return 0;\n}\n`;
    const deep = await collectCharts(newCollect(fakeClient(), () => false), "deep.c", big);
    expect(deep.charts[0].missing).toEqual({ why: "too-big", detail: "its code is nested more than 40 levels deep" });
  });

  test("stopped (Print without flowcharts): what is left is skipped, and a request cut short by it too", async () => {
    let stop = false;
    const client = fakeClient((_, pick) => (pick ? ((stop = true), { type: "superseded" }) : null));
    const got = await collectCharts(newCollect(client, () => stop), "a.c", `${TWO_C}int cube(int x) {\n    return x;\n}\n`);
    expect(names(got)).toEqual([["main", "chart"], ["square", "skipped"], ["cube", "skipped"]]);
    expect(client.asked).toHaveLength(2);
    const next = await collectCharts(newCollect(client, () => true), "b.c", TWO_C);
    expect(next.missing).toEqual({ why: "skipped" });
    expect(client.asked).toHaveLength(2);
  });

  test(`at most ${PRINT_CHART_CAP} charts in one PDF; the rest say so`, async () => {
    const ctx = newCollect(fakeClient(), () => false);
    ctx.left = 1;
    const got = await collectCharts(ctx, "a.c", TWO_C);
    expect(names(got)).toEqual([["main", "chart"], ["square", "cap"]]);
    expect(got.charts[1].missing).toEqual({ why: "cap", cap: PRINT_CHART_CAP });
  });
});

const elements = (nodes: FakeElement[]) => nodes.flatMap((n) => n.all());
const textOf = (el: FakeElement) => el.textContent;

describe("the print DOM", () => {
  test("a heading with the function's name over the export's SVG, scaled to the page; a text alternative; nothing but text from the code", async () => {
    const main = ok((await chartFile("c", TWO_C)).charts[0]);
    // A name and a file name made of markup: they must stay characters.
    const evil = '<img src=x onerror="alert(1)">';
    const chart: FlowChart = { ...main, name: evil };
    const file: FileCharts = { charts: [{ name: evil, chart, layout: layoutChart(chart) }] };
    const [root] = chartFigures(file, `lab/${evil}.c`, LOOK, doc) as unknown as FakeElement[];
    const all = elements([root]);
    expect(all.filter((e) => ["img", "script", "foreignObject", "iframe", "object"].includes(e.tagName))).toEqual([]);
    for (const e of all) for (const name of e.attributes.keys()) expect(name.startsWith("on"), `${e.tagName} ${name}`).toBe(false);
    const heading = all.find((e) => e.tagName === "h2")!;
    expect(heading.textContent).toBe(`Flowchart of ${evil}`);
    expect(serialize(heading)).toContain("&lt;img src=x onerror=\"alert(1)\"&gt;");
    const svg = all.find((e) => e.tagName === "svg" && e.getAttribute("role") === "img")!;
    expect(svg.getAttribute("aria-label")).toBe(`Flowchart of ${evil} in ${evil}.c`);
    // The text alternative: the "Steps as text" outline as the SVG's description.
    const desc = svg.children.find((c): c is FakeElement => c instanceof FakeElement && c.tagName === "desc")!;
    expect(desc.textContent).toMatch(/^1\. Start\. Next: step 2\./);
    // No export footer on paper (the page has its own), and the size fits the page area.
    expect(svg.all().some((e) => e.tagName === "text" && e.textContent === "Made with ExecFlow")).toBe(false);
    expect(Number(svg.getAttribute("width"))).toBeLessThanOrEqual(PRINT_AREA.width);
    expect(Number(svg.getAttribute("height"))).toBeLessThanOrEqual(PRINT_AREA.height);
    const fig = all.find((e) => e.getAttribute("class") === "print-chart")!;
    expect(fig.getAttribute("data-fit")).toBe("whole");
  });

  test("a long chart: one figure per band, the later ones headed as continued, each SVG showing its own band", async () => {
    const main = ok((await chartFile("c", LONG_C)).charts[0]);
    const layout = layoutChart(main);
    const plan = planChart(layout);
    if (plan.fit !== "bands") throw new Error("expected bands");
    const [root] = chartFigures({ charts: [{ name: "main", chart: main, layout }] }, "long.c", LOOK, doc) as unknown as FakeElement[];
    const figs = root.all().filter((e) => e.getAttribute("class") === "print-chart");
    expect(figs.map((f) => f.getAttribute("data-fit"))).toEqual(plan.bands.map(() => "band"));
    expect(figs.map((f) => textOf(f.all().find((e) => e.tagName === "h2")!))).toEqual(plan.bands.map((_, i) => (i ? "Flowchart of main, continued" : "Flowchart of main")));
    figs.forEach((f, i) => {
      const svg = f.all().find((e) => e.tagName === "svg")!;
      const [y0, y1] = plan.bands[i];
      expect(svg.getAttribute("viewBox")).toBe(`0 ${y0} ${Math.ceil(layout.width)} ${y1 - y0}`);
      expect(Number(svg.getAttribute("height"))).toBeCloseTo((y1 - y0) * plan.scale, 1);
      expect(svg.getAttribute("aria-label")).toBe(`Flowchart of main in long.c, part ${i + 1} of ${plan.bands.length}`);
    });
  });

  test("too wide: the sentence and the steps as a list", async () => {
    const main = ok((await chartFile("c", WIDE_C)).charts[0]);
    const [root] = chartFigures({ charts: [{ name: "main", chart: main, layout: layoutChart(main) }] }, "wide.c", LOOK, doc) as unknown as FakeElement[];
    const fig = root.all().find((e) => e.getAttribute("class") === "print-chart")!;
    expect(fig.getAttribute("data-fit")).toBe("too-wide");
    expect(fig.all().some((e) => e.tagName === "svg")).toBe(false);
    expect(textOf(fig.all().find((e) => e.tagName === "p")!)).toBe(chartMissing({ why: "too-wide" }));
    const items = fig.all().filter((e) => e.tagName === "li");
    expect(items.length).toBe(main.nodes.length);
    expect(textOf(items[0])).toMatch(/^1\. Start/);
  });

  it("missing charts and files: one plain sentence each, after a heading for a function (no syntax note without a drawing)", () => {
    const missing: ChartMissing = { why: "timeout" };
    const file: FileCharts = { syntaxError: 3, charts: [{ name: "main", missing }] };
    const [root] = chartFigures(file, "a.c", LOOK, doc) as unknown as FakeElement[];
    expect(root.all().filter((e) => e.tagName === "p").map(textOf)).toEqual(["No flowchart: it took too long to draw."]);
    expect(textOf(root.all().find((e) => e.tagName === "h2")!)).toBe("Flowchart of main");
    const [whole] = chartFigures({ charts: [], missing: { why: "language" } }, "notes.txt", LOOK, doc) as unknown as FakeElement[];
    expect(whole.all().filter((e) => e.tagName === "h2")).toEqual([]);
    expect(whole.all().filter((e) => e.tagName === "p").map(textOf)).toEqual([chartMissing({ why: "language" })]);
  });
});
