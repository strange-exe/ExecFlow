// Save as PDF's flowcharts (the "Flowchart" print option): each chosen C, C++ or Python file is
// followed by one chart per function, drawn by the same worker, layout and SVG export as the
// Flowchart view (export.ts exportSvg, without its footer: the pages have their own).
//
// Fitting a chart to paper (planChart): the page area is the smallest of A4 and US Letter less the
// page margins, the editor-colours padding and a heading. A chart is printed whole, scaled down to
// fit if needed but never below SCALE_FLOOR, where the boxes' 13 px words are 8 px (6 pt), the
// smallest size meant to be read on paper. Taller than a page even at the floor, it is cut into
// page-high bands at its width's scale, each cut in the space between rows of boxes, so every box
// prints whole on one page (a long main is the usual lab program, so leaving it out would defeat
// the option). Too wide to print at the floor (a switch of many cases), it is replaced by its steps
// as text, the view's own outline, with one sentence saying so: a slice of a too-wide drawing would
// cut its columns apart. Every other reason a chart is missing is one plain sentence
// (core/print.ts chartMissing), and the code always prints.
//
// Asking for the charts (collectCharts): the worker lays out one picked function per request, so a
// file costs one request per function, the entry point first (the view's order). A language whose
// tools couldn't be fetched is asked no more in that PDF. At most PRINT_CHART_CAP charts per PDF.
//
// The print DOM (chartFigures) is built with createElement, createTextNode and the export's
// createElementNS calls only: a function or file name is text, never markup. A lazy chunk's part
// (ui/print-charts.ts imports it only when the option is on).
import { editorLanguage, languageById } from "../core/languages";
import { nameOf } from "../core/paths";
import { chartMissing, chartSyntaxNote, type ChartMissing } from "../core/print";
import type { FlowchartClient, FlowchartResult } from "./client";
import { exportSvg, type ExportLook } from "./export";
import { nameText } from "./labels";
import { METRICS, type Layout } from "./layout";
import type { FlowChart } from "./model";
import type { FlowLanguage } from "./pack";
import { pickOf } from "./pick";
import { stepList, type SvgDocument } from "./render";

// ---------------------------------------------------------------- fitting a chart to the page

/** CSS px in a millimetre (96 px to the inch). */
export const MM_PX = 96 / 25.4;
/**
 * The room a chart may take on a page, in CSS px. Width: A4's 210 mm less the 14 mm margins and the
 * editor-colours padding (10 pt a side), so 174 mm (US Letter is wider). Height: US Letter's 279.4 mm
 * less the 14 and 16 mm margins (249 mm; A4 is taller), less 20 mm for the chart's heading and padding.
 */
export const PRINT_AREA = { width: 174 * MM_PX, height: 229 * MM_PX } as const;
/** The smallest the boxes' words may print: 8 CSS px is 6 pt. */
export const MIN_TEXT_PX = 8;
export const SCALE_FLOOR = MIN_TEXT_PX / METRICS.fontSize;

export type ChartPlan =
  | { readonly fit: "whole"; readonly scale: number }
  | { readonly fit: "bands"; readonly scale: number; readonly bands: readonly (readonly [number, number])[] }
  | { readonly fit: "too-wide" };

type Area = { readonly width: number; readonly height: number };

/** How a chart of this layout goes on paper (see the top of the file). */
export function planChart(layout: Layout, area: Area = PRINT_AREA): ChartPlan {
  const whole = Math.min(1, area.width / layout.width, area.height / layout.height);
  if (whole >= SCALE_FLOOR) return { fit: "whole", scale: whole };
  const scale = Math.min(1, area.width / layout.width);
  if (scale < SCALE_FLOOR) return { fit: "too-wide" };
  return { fit: "bands", scale, bands: cutBands(layout, area.height / scale) };
}

/** Edge labels' extent around their baseline (layout.ts LABEL: 10 up, 3 down), plus a pixel each way. */
const LABEL_UP = 11;
const LABEL_DOWN = 4;

/**
 * Cuts [0, layout.height] into bands of at most `bandH`, each cut in the middle of a gap between
 * boxes and edge labels, as low as the band allows but past its first third (so no band is a
 * sliver). Where no such gap exists, the cut falls at the band's full height.
 */
export function cutBands(layout: Layout, bandH: number): [number, number][] {
  const spans = [
    ...layout.boxes.map((b) => [b.y, b.y + b.h] as const),
    ...layout.edges.flatMap((e) => (e.label !== undefined && e.labelAt ? [[e.labelAt.y - LABEL_UP, e.labelAt.y + LABEL_DOWN] as const] : [])),
  ].sort((a, b) => a[0] - b[0]);
  // The gaps' middles, from the spans merged where they overlap.
  const cuts: number[] = [];
  let reach = -Infinity;
  for (const [y0, y1] of spans) {
    if (y0 > reach && reach > -Infinity) cuts.push((reach + y0) / 2);
    reach = Math.max(reach, y1);
  }
  const bands: [number, number][] = [];
  let start = 0;
  const end = layout.height;
  while (end - start > bandH) {
    const limit = start + bandH;
    const fits = cuts.filter((c) => c > start + bandH / 3 && c <= limit);
    const cut = fits.length ? fits[fits.length - 1] : limit;
    bands.push([start, cut]);
    start = cut;
  }
  bands.push([start, end]);
  return bands;
}

// ---------------------------------------------------------------- asking the worker

/** The most charts one PDF draws (each takes a request of its own); the rest say so. */
export const PRINT_CHART_CAP = 100;

export interface PrintChart {
  /** The function's name, as the view's picker has it. */
  readonly name: string;
  readonly chart?: FlowChart;
  readonly layout?: Layout;
  readonly missing?: ChartMissing;
}

export interface FileCharts {
  readonly charts: readonly PrintChart[];
  /** Why the whole file has none. */
  readonly missing?: ChartMissing;
  /** The first syntax mistake's line, when the code has one. */
  readonly syntaxError?: number;
}

/** One PDF's requests: the client, the charts it may still draw, the languages that failed to load, and the student's "Print without flowcharts". */
export interface CollectContext {
  readonly client: { chart: FlowchartClient["chart"] };
  left: number;
  readonly down: Map<FlowLanguage, ChartMissing>;
  readonly stopped: () => boolean;
}

export function newCollect(client: CollectContext["client"], stopped: () => boolean): CollectContext {
  return { client, left: PRINT_CHART_CAP, down: new Map(), stopped };
}

type NotCharts = Exclude<FlowchartResult, { type: "charts" }>;

/** A failed answer's sentence; a failed download also marks its language down for the rest of the PDF. */
function missingFor(ctx: CollectContext, language: FlowLanguage, r: NotCharts): ChartMissing {
  switch (r.type) {
    case "too-big":
      return { why: "file-too-big", detail: r.detail };
    case "superseded":
      return { why: "skipped" };
    case "failed":
      return { why: "failed" };
    case "load-failed":
    case "timeout": {
      if (r.type === "timeout" && r.phase === "parse") return { why: "timeout" };
      const m: ChartMissing = { why: "load-failed", language: languageById(language).label };
      ctx.down.set(language, m);
      return m;
    }
  }
}

/** Every chart of one file, entry point first, each laid out by the worker. */
export async function collectCharts(ctx: CollectContext, path: string, text: string): Promise<FileCharts> {
  const language = editorLanguage(nameOf(path));
  if (!language) return { charts: [], missing: { why: "language" } };
  if (!text.trim()) return { charts: [], missing: { why: "empty" } };
  const down = ctx.down.get(language);
  if (down) return { charts: [], missing: down };
  if (ctx.stopped()) return { charts: [], missing: { why: "skipped" } };
  const first = await ctx.client.chart(language, text, null);
  if (first.type !== "charts") return { charts: [], missing: missingFor(ctx, language, first) };
  const list = first.file.charts;
  const syntaxError = first.file.syntaxError;
  if (!list.length) return { charts: [], missing: { why: "no-functions" }, syntaxError };
  const charts: PrintChart[] = [];
  for (let i = 0; i < list.length; i++) {
    const name = list[i].name;
    if (ctx.stopped() && i > 0) {
      charts.push({ name, missing: { why: "skipped" } });
      continue;
    }
    if (ctx.left <= 0) {
      charts.push({ name, missing: { why: "cap", cap: PRINT_CHART_CAP } });
      continue;
    }
    const r = i === 0 ? first : await ctx.client.chart(language, text, pickOf(list, i));
    if (r.type !== "charts") {
      const m = missingFor(ctx, language, r);
      // A download failing midway (a new worker after a timeout) leaves the rest of the file without charts too.
      charts.push({ name, missing: m.why === "file-too-big" ? { why: "too-big", detail: m.detail } : m });
      continue;
    }
    const c = r.file.charts[r.picked];
    if (r.picked !== i || !c) charts.push({ name, missing: { why: "failed" } });
    else if (c.ok === false) charts.push({ name, missing: { why: "too-big", detail: c.tooBig } });
    else if (c.ok === null || !r.layout) charts.push({ name, missing: { why: "failed" } });
    else {
      ctx.left--;
      charts.push({ name, chart: c, layout: r.layout });
    }
  }
  return { charts, syntaxError };
}

// ---------------------------------------------------------------- the print DOM

/** The DOM calls the print charts use (a Document; unit tests pass a small stand-in). */
export type FigureDocument = SvgDocument & Pick<Document, "createElement">;

/** One decimal: a size attribute, never a long float. */
const px = (n: number) => String(Math.round(n * 10) / 10);

function text<K extends keyof HTMLElementTagNameMap>(doc: FigureDocument, tag: K, cls: string, words: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.setAttribute("class", cls);
  e.appendChild(doc.createTextNode(words));
  return e;
}

function figure(doc: FigureDocument, fit: string, heading: string, ...children: Element[]): HTMLElement {
  const fig = doc.createElement("div");
  fig.setAttribute("class", "print-chart");
  fig.setAttribute("data-fit", fit);
  fig.appendChild(text(doc, "h2", "print-chart-name", heading));
  for (const c of children) fig.appendChild(c);
  return fig;
}

/**
 * The charts of one file as print DOM: a container holding the syntax note, then per function a
 * block headed "Flowchart of <name>" with the export's SVG at its plan's size (a band per page for
 * a long one, the later ones headed "continued"), or the reason it is missing. The SVG's title
 * names it and its <desc> holds the steps as text, its text alternative.
 */
export function chartFigures(file: FileCharts, path: string, look: ExportLook, doc: FigureDocument): HTMLElement[] {
  const root = doc.createElement("div");
  root.setAttribute("class", "print-charts");
  if (file.syntaxError !== undefined && file.charts.some((c) => c.chart)) root.appendChild(text(doc, "p", "print-chart-note", chartSyntaxNote(file.syntaxError)));
  if (file.missing) root.appendChild(text(doc, "p", "print-chart-missing", chartMissing(file.missing)));
  for (const pc of file.charts) {
    const heading = `Flowchart of ${nameText(pc.name)}`;
    if (!pc.chart || !pc.layout) {
      root.appendChild(figure(doc, "missing", heading, text(doc, "p", "print-chart-missing", chartMissing(pc.missing ?? { why: "failed" }))));
      continue;
    }
    const { chart, layout } = pc;
    const steps = stepList(chart);
    const plan = planChart(layout);
    if (plan.fit === "too-wide") {
      const list = doc.createElement("ol");
      list.setAttribute("class", "print-chart-steps");
      for (const s of steps) list.appendChild(text(doc, "li", "", s.text));
      root.appendChild(figure(doc, "too-wide", heading, text(doc, "p", "print-chart-missing", chartMissing({ why: "too-wide" })), list));
      continue;
    }
    const desc = steps.map((s) => s.text).join(" ");
    const draw = (label?: string) => exportSvg({ chart, layout, file: path, look, footer: false, desc, label }, doc);
    if (plan.fit === "whole") {
      const svg = draw();
      svg.setAttribute("width", px(layout.width * plan.scale));
      svg.setAttribute("height", px(layout.height * plan.scale));
      root.appendChild(figure(doc, "whole", heading, svg));
      continue;
    }
    const fileName = nameText(nameOf(path) || path);
    plan.bands.forEach(([y0, y1], i) => {
      const svg = draw(`Flowchart of ${chart.name} in ${fileName}, part ${i + 1} of ${plan.bands.length}`);
      // The export's own width (exportSize rounds it up), so the band shows the whole drawing across.
      const width = Math.ceil(layout.width);
      svg.setAttribute("viewBox", `0 ${y0} ${width} ${y1 - y0}`);
      svg.setAttribute("width", px(width * plan.scale));
      svg.setAttribute("height", px((y1 - y0) * plan.scale));
      root.appendChild(figure(doc, "band", i ? `${heading}, continued` : heading, svg));
    });
  }
  return [root];
}
