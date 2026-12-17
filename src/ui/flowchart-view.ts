// The Flowchart view (a lazy chunk: the workbench imports it the first time the Flowchart tab or
// phone view opens; the worker and the grammars load when it first draws). It follows the open file:
// a chart per function (entry point first, a picker for the rest), redrawn 300 ms after typing stops
// while it is on screen. Reading order: 1. the chart, 2. the picker and zoom, 3. Full screen; the
// legend under the chart names the shapes it uses. The chart is fitted whole to the card when it
// opens (fit(), down to FIT_FLOOR), and refitted as the card resizes until the student zooms.
//
// The chart is one Tab stop: a list of boxes in reading order (arrows, Home, End). Enter or Space,
// or a click, goes to the box's lines in the code; arrows only show the lines (the focus stays in the
// chart). Moving the caret in the code outlines its box. "Steps as text" shows the same chart as a
// text outline (stepList), so the drawing is never the only way to read it. Full screen is a modal
// <dialog> holding this same view (not the Fullscreen API, which iPhone Safari lacks for elements).
import "../styles/flowchart.css";
import arrowsInPath from "@phosphor-icons/core/assets/regular/arrows-in.svg?raw";
import arrowsOutPath from "@phosphor-icons/core/assets/regular/arrows-out.svg?raw";
import listPath from "@phosphor-icons/core/assets/regular/list-numbers.svg?raw";
import minusPath from "@phosphor-icons/core/assets/regular/magnifying-glass-minus.svg?raw";
import plusPath from "@phosphor-icons/core/assets/regular/magnifying-glass-plus.svg?raw";
import { editorLanguage, languageById } from "../core/languages";
import { createFlowchartClient, type FlowchartClient, type FlowchartResult } from "../flowchart/client";
import type { Layout } from "../flowchart/layout";
import type { ChartResult, ChartStub, FlowChart, FlowFile } from "../flowchart/model";
import type { FlowLanguage } from "../flowchart/pack";
import { pickOf, type Pick } from "../flowchart/picked";
import { canCopyImages } from "../core/snippet";
import { BRAND_MARK, tileColorAt } from "../editor/brand-mark";
import {
  chooseExportScale, drawExport, exportFileName, exportSize, exportSvg, footerWhat, markSpot, printColors, type ExportColors, type ExportInput, type ExportLook,
} from "../flowchart/export";
import { kindSwatch, LEGEND, renderChart, stepList, TRACE_LEGEND, traceSwatch } from "../flowchart/render";
import { lastRun, onRun } from "../flowchart/last-run";
import { C_VALUES_NOTE, NO_STEPS_WORDS, stepsFor, type StepModel, type StepsResult } from "../flowchart/steps";
import { chipText, edgeKey, ranUntraced, traceChart, traceSummary, type ChartTrace } from "../flowchart/trace";
import { TRACE_STEPS } from "../runner/run-trace";
import type { StepsShown } from "./run-stepper";
import { openModal } from "./dialogs";
import { downloadBlob, h, svg } from "./dom";
import { icon, pathData } from "./icons";
import { menuButton, type MenuItem } from "./menu";

/** The export's colours, one choice remembered for the session (this page's life). */
let exportChoice: "print" | "match" = "print";

/** The open file, as the view needs it. */
export interface ChartFile {
  id: string;
  path: string;
  text: string;
}

/** What the view asks of the workbench. */
export interface ChartHost {
  file(): ChartFile | null;
  /** Selects lines `from` to `to` (1-based) of the file in the editor; moves the focus there when asked. */
  select(id: string, from: number, to: number, focus: boolean): void;
  /** The caret's 1-based line in the open file, or null. */
  caretLine(): number | null;
  /** Phones: the code is another view; going to the code shows it first. */
  showCode(): void;
  /**
   * The step-through of the chart drawn (the run strip's stepper, run-stepper.ts): its steps with a
   * way to show any step on this chart, why it has none, or nothing (no chart).
   */
  steps(shown: StepsShown): void;
}

export interface FlowchartView {
  setVisible(on: boolean): void;
  /** Another file became the open one (or none). */
  fileChanged(): void;
  /** The open file was edited. */
  docChanged(): void;
  /** The caret moved in the open file. */
  caretMoved(): void;
  /**
   * A run's steps are wanted while the chart is off screen (a phone's code view, a hidden board):
   * the chart is drawn anyway, so the stepper and the code's counts get the run's steps.
   */
  prepareSteps(): void;
}

type State = "none" | "other" | "empty" | "loading" | "ready" | "too-big" | "no-functions" | "failed" | "timeout";

export const REDRAW_MS = 300;
/** The loading words wait this long (the Doherty threshold), so a quick draw shows no flash of text. */
export const LOADING_WORDS_MS = 400;
const ZOOM = { min: 0.25, max: 2, step: 1.25 };
/** Fit draws no smaller than this to fit a chart whole: the boxes' 13 px words stay about 10 px. */
export const FIT_FLOOR = 0.75;

// The panel's Maximise uses the corners icons; full screen, a different thing, uses arrows.
const LOCAL_ICONS = { minus: minusPath, plus: plusPath, list: listPath, out: arrowsOutPath, in: arrowsInPath };
function localIcon(name: keyof typeof LOCAL_ICONS) {
  return svg(
    "svg",
    { class: "icon", viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": "true", focusable: "false" },
    ...pathData(LOCAL_ICONS[name]).map((d) => svg("path", { d })),
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function createFlowchartView(panel: HTMLElement, host: ChartHost, client: FlowchartClient = createFlowchartClient()): FlowchartView {
  // ---------------------------------------------------------------- the view's parts
  const picker = h("select", { id: "fc-picker", class: "fc-picker" });
  const pickerLabel = h("label", { class: "fc-label", for: "fc-picker" }, "Function");
  const zoomOut = h("button", { type: "button", class: "icon-btn", id: "fc-zoom-out", "aria-label": "Zoom out", title: "Zoom out (Ctrl+wheel)" }, localIcon("minus"));
  const zoomIn = h("button", { type: "button", class: "icon-btn", id: "fc-zoom-in", "aria-label": "Zoom in", title: "Zoom in (Ctrl+wheel)" }, localIcon("plus"));
  // A word, not an icon (Workbench Pro): "Fit" is clearer than a frame glyph, and short enough for a phone.
  const fitButton = h("button", { type: "button", class: "fc-tool fc-fit", id: "fc-fit", title: "Fit the whole chart in view" }, "Fit");
  const stepsToggle = h("button", { type: "button", class: "fc-tool", id: "fc-steps-toggle", "aria-expanded": "false", "aria-controls": "fc-steps", title: "Steps as text" }, localIcon("list"), h("span", { class: "fc-tool-words" }, "Steps as text"));
  const fullButton = h("button", { type: "button", class: "icon-btn", id: "fc-full", "aria-label": "Full screen", title: "Full screen" }, localIcon("out"));
  const exportButton = h("button", { type: "button", class: "fc-tool", id: "fc-export", title: "Export the flowchart" }, icon("download-simple"), h("span", { class: "fc-tool-words" }, "Export"));
  // One bar (Workbench Pro, item 6): the function, then zoom (out, in, Fit), then the chart's
  // other views and outputs at the end. The Output tab's tool row is hidden on this tab (app.css).
  // On the chart board (Flow Board, 1100 px and wider) the bar starts with the board's name, where
  // the console's tab named it before; elsewhere a tab or the dialog names the view (flowchart.css).
  // Shown with a run trace (Flow Board): what the thick lines and chips are.
  const traceCaption = h("p", { class: "fc-trace-caption", id: "fc-trace-caption" }, "Last run");
  traceCaption.hidden = true;
  const toolbar = h(
    "div",
    { class: "fc-toolbar" },
    h("h2", { class: "fc-title" }, "Flowchart"),
    h("div", { class: "fc-group fc-pick" }, pickerLabel, picker),
    h("div", { class: "fc-group", role: "group", "aria-label": "Zoom" }, zoomOut, zoomIn, fitButton),
    // In the room the bar has left (flowchart.css): it never wraps the bar, and cuts short instead.
    traceCaption,
    // At the bar's end; on a very narrow bar (a 320 px phone) these three wrap together to a second row.
    h("div", { class: "fc-group fc-end" }, stepsToggle, exportButton, fullButton),
  );
  // An export's result, said politely (Capture snippet's status line).
  const status = h("p", { class: "fc-status", id: "fc-status", role: "status" });
  const bannerText = h("span", { class: "fc-banner-text" });
  const bannerGo = h("button", { type: "button", class: "text-btn fc-banner-go" });
  const banner = h("div", { class: "fc-banner" }, icon("warning", "fc-banner-icon"), bannerText, bannerGo);
  banner.hidden = true;
  const stage = h("div", { class: "fc-stage" });
  // The shapes this chart uses, each with its name (a list: a screen reader hears how many).
  const legend = h("ul", { class: "fc-legend", id: "fc-legend", "aria-label": "Shapes" });
  legend.hidden = true;
  // Phones fold the legend (owner, 2026-11-19): a Key button in the chart's empty top-left corner
  // opens it over the chart, so the key costs the chart no room. From 900 px the button is hidden
  // (flowchart.css) and the legend shows as before. The wrapper is `display: contents` there, so the
  // stage and legend lay out as the view's own children.
  const keyButton = h("button", { type: "button", class: "fc-key", id: "fc-key", "aria-expanded": "false", "aria-controls": "fc-legend" }, "Key");
  const stageWrap = h("div", { class: "fc-stage-wrap" }, stage, keyButton, legend);
  const setKeyOpen = (open: boolean) => {
    keyButton.setAttribute("aria-expanded", String(open));
    root.dataset.key = open ? "open" : "closed";
  };
  // A Tab stop of its own, so a long outline scrolls by keyboard (WCAG 2.1.1; WebKit scrolls a box
  // only once something in it has focus).
  const steps = h("ol", { class: "fc-steps", id: "fc-steps", "aria-label": "Steps as text", tabindex: "0" });
  steps.hidden = true;
  const skeleton = h("div", { class: "fc-skeleton", "aria-hidden": "true" }, h("span", null), h("span", null), h("span", null));
  const messageText = h("p", { class: "fc-message-text" });
  const retry = h("button", { type: "button", class: "btn", id: "fc-retry" }, "Retry");
  retry.hidden = true;
  // A polite live region: what the view says (loading, a mistake, too big, failed) is heard once.
  const message = h("div", { class: "fc-message", role: "status" }, messageText, skeleton, retry);
  // The run trace in words, said once after each traced run (the chart's thick lines and chips are
  // aria-hidden; Steps as text has the counts box by box).
  const traceSaid = h("p", { class: "visually-hidden", id: "fc-trace-said", role: "status" });
  const root = h("div", { class: "fc-view", "data-state": "none", "data-key": "closed" }, toolbar, status, banner, stageWrap, steps, message, traceSaid);
  panel.append(root);
  keyButton.addEventListener("click", () => setKeyOpen(keyButton.getAttribute("aria-expanded") !== "true"));
  // Escape folds an open key and hands the focus back to its button (the dialog's own Escape, in
  // full screen, is left alone while the key is closed). On the document, not the view: Safari
  // doesn't focus a button it clicks, so after a tap on Key the focus is still outside the view.
  root.ownerDocument.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || root.dataset.key !== "open" || keyButton.offsetParent === null) return;
    e.preventDefault();
    e.stopPropagation();
    setKeyOpen(false);
    keyButton.focus();
  });
  const dialog = h("dialog", { class: "fc-dialog", id: "fc-dialog", "aria-label": "Flowchart, full screen" });

  // ---------------------------------------------------------------- state
  let visible = false;
  let stale = true;
  let redrawTimer: ReturnType<typeof setTimeout> | undefined;
  let wordsTimer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;
  /** The file whose chart is shown: its id, text, language, results, and the picked chart with its layout (made in the worker). */
  let shown: { id: string; text: string; lang: FlowLanguage; file: FlowFile; picked: number; layout: Layout | null } | null = null;
  /** The run trace drawn on the chart (Python, while the file's text is what ran). */
  let traced: ChartTrace | null = null;
  let traceCache: { key: string; value: ChartTrace | null } | null = null;
  /** Traces already drawn in (run serial and chart): a redraw of the same one appears at once. */
  const drawnIn = new Set<string>();
  /** The last trace said in the live region, so a redraw doesn't say it again. */
  let saidKey = "";
  /** The function shown, by name and occurrence (C++ overloads and Python redefinitions share a name). */
  let chosen: Pick | null = null;
  /**
   * The file `chosen` was picked in. Kept apart from `shown`, which a timeout or failure clears: a
   * Retry, or a redraw after an edit, still charts the function the student picked.
   */
  let chosenFile: string | null = null;
  /** Whether the draw on screen asked for `chosen`, and how the last such draw failed (if it did). */
  let askedPick = false;
  let pickFailure: State | null = null;
  let chart: FlowChart | null = null;
  let layout: Layout | null = null;
  let svgEl: SVGSVGElement | null = null;
  let zoom = 1;
  /** The zoom follows the width (fit) until the student zooms. */
  let fitting = true;
  let focusIndex = 0;

  function setState(state: State, words = "", canRetry = false) {
    root.dataset.state = state;
    if (state !== "loading") notePickOutcome(state);
    clearTimeout(wordsTimer);
    const loading = state === "loading";
    skeleton.hidden = !loading;
    messageText.textContent = loading ? "" : words;
    if (loading) wordsTimer = setTimeout(() => (messageText.textContent = words), LOADING_WORDS_MS);
    retry.hidden = !canRetry;
    const drawn = state === "ready";
    stage.hidden = !drawn;
    legend.hidden = !drawn;
    keyButton.hidden = !drawn;
    if (!drawn) setKeyOpen(false);
    steps.hidden = !drawn || stepsToggle.getAttribute("aria-expanded") !== "true";
    // The picker stays for a function that is too big (another may fit); zoom needs a drawing.
    toolbar.hidden = !(drawn || state === "too-big");
    for (const b of [zoomOut, fitButton, zoomIn, stepsToggle, exportButton]) b.hidden = !drawn;
    if (!drawn) say("", "");
    message.hidden = drawn;
    if (!drawn) {
      banner.hidden = true;
      traceCaption.hidden = true;
      root.dataset.trace = "none";
      unpaint();
      // No chart, no steps (a redraw's loading keeps the stepper until the chart is back).
      if (!loading) host.steps(null);
    }
  }

  /**
   * The picker is hidden in the timeout and failed states, so a picked function that always fails
   * would trap Retry in a loop. The first Retry (or redraw) keeps the pick; when it fails the same
   * way, the next draw charts the entry point again.
   */
  function notePickOutcome(state: State) {
    const failed = state === "timeout" || state === "failed";
    if (!askedPick || !failed) return void (pickFailure = null);
    if (pickFailure === state) {
      chosenFile = null;
      pickFailure = null;
    } else {
      pickFailure = state;
    }
  }

  const langName = (lang: FlowLanguage) => languageById(lang).label;

  // ---------------------------------------------------------------- drawing
  function schedule(delay: number) {
    clearTimeout(redrawTimer);
    if (!visible) {
      stale = true;
      return;
    }
    redrawTimer = setTimeout(() => void draw(), delay);
  }

  async function draw() {
    stale = false;
    clearTimeout(redrawTimer);
    const f = host.file();
    const my = ++token;
    if (!f) return void (forget(), setState("none", "Open a C, C++ or Python file to see its flowchart."));
    const lang = editorLanguage(f.path);
    if (!lang) return void (forget(), setState("other", "Flowcharts are for C, C++ and Python files."));
    if (!f.text.trim()) return void (forget(), setState("empty", "This file is empty. Write some code to see its flowchart."));
    // A redraw of the chart on screen keeps it until the new one is ready; anything else shows loading.
    if (!(shown && shown.id === f.id && root.dataset.state === "ready")) setState("loading", `Loading the ${langName(lang)} flowchart tools...`);
    const pick = chosenFile === f.id ? chosen : null;
    const result = await client.chart(lang, f.text, pick);
    if (my !== token) return; // a newer draw (another file, more typing) owns the view
    askedPick = pick !== null;
    show(f, lang, result);
  }

  /** Nothing to chart: the worker keeps its loaded grammars for the next file. */
  function forget() {
    shown = null;
    chosenFile = null;
    chart = null;
  }

  function show(f: ChartFile, lang: FlowLanguage, result: FlowchartResult) {
    switch (result.type) {
      case "superseded":
        return;
      case "too-big":
        shown = null;
        return setState("too-big", `This file is too big for a flowchart: ${result.detail}.`);
      case "timeout":
        shown = null;
        return setState("timeout", "The flowchart took too long to draw.", true);
      case "load-failed":
        shown = null;
        askedPick = false; // a missing download says nothing about the picked function
        return setState("failed", `Couldn't load the ${langName(lang)} flowchart tools. Check the connection, then try again.`, true);
      case "failed":
        shown = null;
        return setState("failed", "The flowchart couldn't be drawn.", true);
      case "charts": {
        const sameFile = chosenFile === f.id;
        shown = { id: f.id, text: f.text, lang, file: result.file, picked: result.picked, layout: result.layout };
        if (!result.file.charts.length) return setState("no-functions", "No functions in this file yet.");
        // The worker falls back to the entry point when the picked function is gone.
        const now = pickOf(result.file.charts, result.picked);
        if (!sameFile || !chosen || chosen.name !== now.name || chosen.nth !== now.nth) {
          fitting = true;
          focusIndex = 0;
        }
        chosen = now;
        chosenFile = f.id;
        fillPicker(result.file.charts);
        drawChosen();
      }
    }
  }

  /** Only the picked function is charted, so "(too big)" marks the functions known to be (once picked). */
  function fillPicker(charts: (ChartResult | ChartStub)[]) {
    const options = charts.map((c, i) => h("option", { value: String(i) }, c.ok === false ? `${c.name} (too big)` : c.name));
    const same = picker.options.length === options.length && options.every((o, i) => picker.options[i].textContent === o.textContent);
    if (!same) picker.replaceChildren(...options);
    picker.value = String(shown?.picked ?? 0);
  }

  function drawChosen() {
    const file = shown?.file;
    const result = file?.charts[shown!.picked];
    if (!file || !result) return;
    // The worker charts the function it lays out: a stub here means a reply that doesn't fit.
    if (result.ok === null) return setState("failed", "The flowchart couldn't be drawn.", true);
    if (!result.ok) {
      chart = null;
      // "it has more than 400 steps" reads "This function has more than 400 steps; open a smaller function."
      return setState("too-big", `${result.tooBig.replace(/^it /, "This function ")}; open a smaller function.`);
    }
    // The worker sends a layout with every chart it can draw; without one there is nothing to show.
    if (!shown!.layout) return setState("failed", "The flowchart couldn't be drawn.", true);
    chart = result;
    layout = shown!.layout;
    // The last traced run of this file, while its text is still what ran (every Python run; a C or
    // C++ run only with steps, so a plain Run leaves none).
    const run = lastRun(shown!.id, shown!.text);
    // A Python file's first chart is its top level; a C or C++ file's charts are all functions.
    const python = shown!.lang === "python";
    const program = python && shown!.picked === 0;
    // One run and one function: the same text, so the same chart and the same counts (mapped once).
    const key = run ? `${run.serial}:${shown!.picked}` : "";
    if (run && traceCache?.key !== key) traceCache = { key, value: traceChart(result, run.trace, program) };
    traced = run ? traceCache!.value : null;
    const hadFocus = stage.contains(document.activeElement);
    svgEl = renderChart(result, layout, document, undefined, traced);
    if (traced && !drawnIn.has(key)) {
      drawnIn.add(key);
      svgEl.classList.add("fc-trace-new"); // draws in once (flowchart.css), not on every redraw
    }
    stage.replaceChildren(svgEl);
    root.dataset.trace = traced ? "shown" : "none";
    // A function the last run never called says so, rather than looking like a chart with no run.
    // A generator or coroutine ran, but its lines aren't recorded (the Python helper skips them).
    const untraced = !traced && run !== null && ranUntraced(result, run.trace, program);
    traceCaption.hidden = !run;
    // A short word in the bar; the whole sentence in its title (and the live region says it).
    const [short, whole] = traced
      ? ["Last run", "Path of the last run"]
      : untraced
        ? ["Not traced", python ? "Ran in the last run; generators aren't traced" : "Ran in the last run, without steps"]
        : ["Not called", "Not called in the last run"];
    traceCaption.textContent = short;
    traceCaption.title = whole;
    steps.replaceChildren(...stepList(result, traced).map((s) => h("li", null, s.text)));
    const kinds = new Set(result.nodes.map((n) => n.kind));
    legend.replaceChildren(
      ...LEGEND.filter((e) => kinds.has(e.kind) || (e.also !== undefined && kinds.has(e.also))).map((e) => h("li", { "data-kind": e.kind }, kindSwatch(e.kind), e.words)),
      ...(traced ? TRACE_LEGEND.map((e) => h("li", { "data-trace": e.which }, traceSwatch(e.which), e.words)) : []),
    );
    setState("ready");
    if (run && key !== saidKey && visible) {
      saidKey = key;
      traceSaid.textContent = traced
        ? traceSummary(result, traced, program, TRACE_STEPS)
        : untraced
          ? python ? `${result.name} ran in the last run; generators and coroutines aren't traced.` : `${result.name} ran in the last run, without steps.`
          : `${result.name} wasn't called in the last run.`;
    }
    if (file.syntaxError !== undefined) {
      bannerText.textContent = `Line ${file.syntaxError} has a mistake, so this part of the chart may be incomplete.`;
      bannerGo.textContent = `Go to line ${file.syntaxError}`;
      bannerGo.dataset.line = String(file.syntaxError);
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
    focusIndex = clamp(focusIndex, 0, result.nodes.length - 1);
    for (const g of nodes()) g.tabIndex = -1;
    const first = nodes()[focusIndex];
    if (first) first.tabIndex = 0;
    // A run's trace redraws the chart under a student browsing it: the focus stays on its box.
    if (hadFocus && first) first.focus({ preventScroll: true });
    if (fitting) fit();
    else applyZoom();
    markCaret(false);
    publishSteps(result, run, program, key);
  }

  // ---------------------------------------------------------------- the step-through
  /** The steps of one run on one chart (the same key as the trace): a redraw keeps the stepper's step. */
  let stepsCache: { key: string; value: StepsResult } | null = null;
  /** The chart's steps go to the run strip's stepper; it calls back to show a step here (paintStep). */
  function publishSteps(result: FlowChart, run: ReturnType<typeof lastRun>, program: boolean, key: string) {
    unpaint();
    const id = shown!.id;
    if (!run || stepsCache?.key !== key) stepsCache = { key, value: stepsFor(result, run?.trace, { program, lang: shown!.lang }) };
    const steps = stepsCache.value;
    // C and C++ without a run with steps: the sentence and the "Run with steps" action.
    if (!steps.ok) return host.steps({ fileId: id, words: NO_STEPS_WORDS[steps.reason], ...(steps.reason === "on-request" ? { offer: "run-steps" as const } : {}) });
    host.steps({ fileId: id, model: steps, paint: (k) => paintStep(result, steps, k), ...(shown!.lang === "python" ? {} : { valuesNote: C_VALUES_NOTE }) });
  }
  /**
   * Elements paintStep restyled, with what their own style said before: render.ts paints colours
   * on the elements themselves (the export needs them), so the step's marks go there too, through
   * the style object (never a style attribute string), and come off the same way.
   */
  const restyled = new Map<SVGElement, Record<string, string>>();
  function restyle(el: SVGElement, props: Record<string, string> | null) {
    if (props) {
      if (!restyled.has(el)) restyled.set(el, Object.fromEntries(Object.keys(props).map((p) => [p, el.style.getPropertyValue(p)])));
      for (const [p, v] of Object.entries(props)) el.style.setProperty(p, v);
    } else {
      const was = restyled.get(el);
      if (!was) return;
      for (const [p, v] of Object.entries(was)) el.style.setProperty(p, v);
      restyled.delete(el);
    }
  }
  /** Takes the step's marks off the chart (an edit, no chart). */
  function unpaint() {
    delete root.dataset.step;
    for (const el of [...restyled.keys()]) restyle(el, null);
    if (!svgEl) return;
    for (const g of svgEl.querySelectorAll("[data-now], [data-taken]")) {
      g.removeAttribute("data-now");
      g.removeAttribute("data-taken");
    }
  }
  const NOW = { stroke: "var(--focus)", "stroke-width": "2.5px" };
  const PLAIN_HEAD = { fill: "var(--border-strong)" };
  /**
   * Step k on the chart drawn now: its box is the current one (data-now, and a 2.5 px outline in
   * the focus pink: a thicker shape as well as a colour), the connectors taken so far keep the
   * trace's ink (data-taken; the rest show plain, flowchart.css), and each chip counts the times so far.
   */
  function paintStep(result: FlowChart, model: StepModel, k: number) {
    if (!svgEl || !layout || chart !== result) return;
    for (const el of [...restyled.keys()]) if (!svgEl.contains(el)) restyled.delete(el);
    const s = model.step(k);
    root.dataset.step = String(s.k);
    const nowId = String(result.nodes[s.node]?.id ?? -1);
    for (const g of nodes()) {
      const now = g.getAttribute("data-node") === nowId;
      if (now) g.setAttribute("data-now", "true");
      else g.removeAttribute("data-now");
      for (const shape of g.querySelectorAll<SVGElement>(":scope > :is(rect, polygon, circle):not(.fc-ring)")) restyle(shape, now ? NOW : null);
    }
    // Connectors are counted by the layout's edges (one drawn line can stand for several of the chart's).
    const counts = model.edgeCountsAt(s.k);
    const byKey = new Map<string, number>();
    result.edges.forEach((e, i) => byKey.set(edgeKey(e), (byKey.get(edgeKey(e)) ?? 0) + counts[i]));
    for (const g of svgEl.querySelectorAll<SVGGElement>("[data-edge]")) {
      const edge = layout.edges[Number(g.getAttribute("data-edge"))];
      const n = edge ? (byKey.get(edgeKey(edge)) ?? 0) : 0;
      if (n > 0) g.setAttribute("data-taken", String(n));
      else g.removeAttribute("data-taken");
      if (g.getAttribute("data-part") === "count") {
        const text = g.querySelector("text");
        if (text && n > 0) text.textContent = chipText(n);
        continue;
      }
      // A connector the full run took but this step hasn't yet: its arrowhead goes plain too.
      const head = g.querySelector<SVGElement>(':scope > [data-part="arrow"]');
      if (head && g.hasAttribute("data-count")) restyle(head, n > 0 ? null : PLAIN_HEAD);
    }
  }

  const nodes = () => (svgEl ? [...svgEl.querySelectorAll<SVGGElement>("g[data-node]")] : []);

  // ---------------------------------------------------------------- zoom and pan
  function applyZoom(anchor?: { x: number; y: number }) {
    if (!svgEl || !layout) return;
    const before = svgEl.getBoundingClientRect().width || layout.width;
    const [w, h] = [Math.round(layout.width * zoom), Math.round(layout.height * zoom)];
    svgEl.setAttribute("width", String(w));
    svgEl.setAttribute("height", String(h));
    // The run trace's chips stay their own size below 100 % (flowchart.css): an 11 px count. By the
    // scale the chart is really drawn at (its rounded size against its viewBox), so never 10.99 px.
    const drawn = Math.min(w / layout.width, h / layout.height);
    svgEl.style.setProperty("--fc-chip-k", String(drawn < 1 ? 1 / drawn : 1));
    if (anchor) {
      // Keep the point under the pointer where it was.
      const ratio = (layout.width * zoom) / before;
      stage.scrollLeft = (stage.scrollLeft + anchor.x) * ratio - anchor.x;
      stage.scrollTop = (stage.scrollTop + anchor.y) * ratio - anchor.y;
    }
  }
  /**
   * Fit (on opening, and the Fit button): the whole chart in the card, never larger than full size.
   * A chart too tall to fit whole above FIT_FLOOR stops there and scrolls down; one too wide for
   * the floor still fits the width (no sideways scrolling).
   */
  function fit() {
    if (!layout) return;
    const across = stage.clientWidth - 16;
    const down = stage.clientHeight - 16;
    fitting = true;
    // Not laid out yet (hidden): drawn at full size, fitted when shown.
    if (across <= 0 || down <= 0) zoom = 1;
    else {
      const width = Math.min(1, across / layout.width);
      const whole = Math.min(width, down / layout.height);
      zoom = clamp(whole >= FIT_FLOOR ? whole : Math.min(width, FIT_FLOOR), ZOOM.min, ZOOM.max);
    }
    applyZoom();
  }
  function zoomBy(factor: number, anchor?: { x: number; y: number }) {
    fitting = false;
    zoom = clamp(zoom * factor, ZOOM.min, ZOOM.max);
    applyZoom(anchor);
  }
  zoomIn.addEventListener("click", () => zoomBy(ZOOM.step));
  zoomOut.addEventListener("click", () => zoomBy(1 / ZOOM.step));
  fitButton.addEventListener("click", fit);
  stage.addEventListener(
    "wheel",
    (e) => {
      // A plain wheel scrolls; Ctrl (or Cmd, or a trackpad pinch, which arrives as Ctrl+wheel) zooms.
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY / 300), { x: e.clientX - r.left, y: e.clientY - r.top });
    },
    { passive: false },
  );
  // Drag to pan (mouse, pen or one finger); two fingers pinch to zoom.
  const pointers = new Map<number, { x: number; y: number }>();
  let dragged = false;
  let pinchFrom = 0;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragged = false;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchFrom = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  stage.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const next = { x: e.clientX, y: e.clientY };
    if (pointers.size === 2) {
      pointers.set(e.pointerId, next);
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchFrom > 0 && Math.abs(d - pinchFrom) > 2) {
        const r = stage.getBoundingClientRect();
        zoomBy(d / pinchFrom, { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top });
        pinchFrom = d;
      }
      dragged = true;
      return;
    }
    const dx = next.x - last.x;
    const dy = next.y - last.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    if (!dragged) stage.setPointerCapture(e.pointerId);
    dragged = true;
    stage.scrollLeft -= dx;
    stage.scrollTop -= dy;
    pointers.set(e.pointerId, next);
  });
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchFrom = 0;
  };
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);
  new ResizeObserver(() => {
    if (fitting && visible) fit();
  }).observe(stage);

  // ---------------------------------------------------------------- chart and code
  function linesOf(g: Element): [number, number] {
    return [Number(g.getAttribute("data-line-from")), Number(g.getAttribute("data-line-to"))];
  }
  function goToCode(g: Element, focus: boolean) {
    const f = host.file();
    if (!f || f.id !== shown?.id) return;
    const [from, to] = linesOf(g);
    if (focus) host.showCode();
    host.select(f.id, from, to, focus);
  }
  stage.addEventListener("click", (e) => {
    if (dragged) {
      dragged = false;
      return;
    }
    const g = (e.target as Element).closest("g[data-node]");
    if (!g) return;
    moveFocus(nodes().indexOf(g as SVGGElement), false);
    goToCode(g, true);
  });
  function moveFocus(i: number, focus = true) {
    const all = nodes();
    if (i < 0 || i >= all.length) return;
    all[focusIndex]?.setAttribute("tabindex", "-1");
    focusIndex = i;
    all[i].setAttribute("tabindex", "0");
    if (focus) {
      all[i].focus({ preventScroll: true });
      reveal(all[i]);
    }
  }
  stage.addEventListener("keydown", (e) => {
    const g = (e.target as Element).closest?.("g[data-node]");
    if (!g || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = nodes();
    const i = all.indexOf(g as SVGGElement);
    const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      const j = clamp(to, 0, all.length - 1);
      moveFocus(j);
      // Browsing shows the box's lines in the code; the focus stays here.
      goToCode(all[j], false);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      goToCode(g, true);
    }
  });
  /** Scrolls the stage the least that shows the box (nothing when it is already in view). */
  function reveal(g: Element) {
    const r = g.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const pad = 12;
    if (r.top < s.top) stage.scrollTop -= s.top - r.top + pad;
    else if (r.bottom > s.bottom) stage.scrollTop += r.bottom - s.bottom + pad;
    if (r.left < s.left) stage.scrollLeft -= s.left - r.left + pad;
    else if (r.right > s.right) stage.scrollLeft += r.right - s.right + pad;
  }
  /** Outlines the box whose lines hold the caret (the smallest one when boxes nest). */
  function markCaret(scroll: boolean) {
    if (!chart || !svgEl) return;
    const line = host.caretLine();
    const f = host.file();
    let best: SVGGElement | null = null;
    let span = Infinity;
    if (line !== null && f && f.id === shown?.id) {
      for (const g of nodes()) {
        const [from, to] = linesOf(g);
        if (from <= line && line <= to && to - from < span) [best, span] = [g, to - from];
      }
    }
    for (const g of nodes()) if (g !== best) g.removeAttribute("data-current");
    if (best && best.getAttribute("data-current") !== "true") {
      best.setAttribute("data-current", "true");
      if (scroll && visible) reveal(best);
    }
  }

  picker.addEventListener("change", () => {
    const charts = shown?.file.charts;
    const i = Number(picker.value);
    if (!charts?.[i]) return;
    chosen = pickOf(charts, i);
    chosenFile = shown!.id;
    fitting = true;
    focusIndex = 0;
    // The worker lays the picked chart out (it can take most of a second); the chart on screen stays until then.
    void draw();
  });
  bannerGo.addEventListener("click", () => {
    const f = host.file();
    const line = Number(bannerGo.dataset.line);
    if (!f || !line) return;
    host.showCode();
    host.select(f.id, line, line, true);
  });
  retry.addEventListener("click", () => {
    retry.hidden = true;
    void draw();
  });
  stepsToggle.addEventListener("click", () => {
    const open = stepsToggle.getAttribute("aria-expanded") !== "true";
    stepsToggle.setAttribute("aria-expanded", String(open));
    steps.hidden = !open || root.dataset.state !== "ready";
  });

  // ---------------------------------------------------------------- full screen
  function setFullLabel(full: boolean) {
    const words = full ? "Exit full screen" : "Full screen";
    fullButton.setAttribute("aria-label", words);
    fullButton.title = `${words}${full ? " (Esc)" : ""}`;
    fullButton.replaceChildren(localIcon(full ? "in" : "out"));
  }
  // Put back before the dialog helper returns the focus to the button (listeners run in order).
  dialog.addEventListener("close", () => {
    panel.append(root);
    setFullLabel(false);
    if (fitting) fit();
  });
  fullButton.addEventListener("click", () => {
    if (dialog.open) return dialog.close();
    dialog.append(root);
    setFullLabel(true);
    openModal(dialog, fullButton, () => fullButton);
    if (fitting) fit();
  });

  // ---------------------------------------------------------------- export: PNG, SVG, copy
  function say(text: string, tone: "" | "info" | "success" | "error") {
    status.textContent = text;
    if (tone) status.dataset.tone = tone;
    else delete status.dataset.tone;
  }
  /** Where a download's link goes: the open dialog (the page behind it is inert), else the page. */
  const linkParent = () => (dialog.open ? dialog : document.body);

  let probe: CanvasRenderingContext2D | null | undefined;
  /** A CSS colour as #rrggbb (the canvas spells opaque colours so), or `fallback` when it isn't one. */
  function hex(value: string, fallback: string): string {
    probe ??= document.createElement("canvas").getContext("2d");
    const v = value.trim();
    if (!probe || !v) return fallback;
    // Set over two different colours: an invalid value leaves each as it was, a valid one wins both.
    const read = (base: string) => ((probe!.fillStyle = base), (probe!.fillStyle = v), String(probe!.fillStyle));
    const [a, b] = [read("#000000"), read("#ffffff")];
    return a === b && /^#[0-9a-f]{6}$/.test(a) ? a : fallback;
  }

  /** The look at click time: Print-safe light, or the editor's theme read from the view's own tokens. */
  function exportLook(): ExportLook {
    const print = printColors();
    const css = getComputedStyle(root);
    const fonts = { codeFont: css.getPropertyValue("--font-code").trim() || "monospace", uiFont: css.getPropertyValue("--font-ui").trim() || "sans-serif" };
    if (exportChoice === "print") return { colors: print, ...fonts };
    const colors = { ...print };
    for (const k of Object.keys(print) as (keyof ExportColors)[]) colors[k] = hex(css.getPropertyValue(`--${k}`), print[k]);
    return { colors, ...fonts };
  }

  /** The chart on screen, ready to export (null when nothing is drawn). */
  function exportInput(): ExportInput | null {
    const f = host.file();
    if (!chart || !layout || !shown || !f || f.id !== shown.id || root.dataset.state !== "ready") return null;
    // The trace as shown: none once an edit made it stale.
    return { chart, layout, file: f.path, look: exportLook(), trace: root.dataset.trace === "shown" ? traced : null };
  }

  type Failure = "too-big" | "device" | "privacy";
  const failure = (reason: Failure) => Object.assign(new Error(reason), { reason });
  const failText = (e: unknown) => {
    switch ((e as { reason?: Failure }).reason) {
      case "too-big":
        return "This chart is too big for a PNG. Download SVG instead.";
      case "device":
        return "Couldn't make an image this big on this device. Download SVG instead.";
      case "privacy":
        return "This browser's privacy settings blocked the image. If the address bar offers to allow it, allow it and try again.";
      default:
        return "Couldn't make the image. Try again.";
    }
  };

  /**
   * The mark's tile, read back: blank pixels mean the canvas failed (too big for this device);
   * other colours mean the browser hid the drawing (privacy settings add noise or blank it).
   */
  function readback(ctx: CanvasRenderingContext2D, spot: { x: number; y: number; size: number }, scale: number): "ok" | Failure {
    const k = spot.size / BRAND_MARK.view;
    let blank = true;
    // Two points of the tile clear of the chevrons: between their tops, and the middle; each read
    // against the tile's gradient at that pixel's centre (the logo's blue-to-teal ramp).
    for (const [vx, vy] of [[16, 5], [16, 16]]) {
      const [px, py] = [Math.floor((spot.x + vx * k) * scale), Math.floor((spot.y + vy * k) * scale)];
      const hex = tileColorAt(((px + 0.5) / scale - spot.x) / k, ((py + 0.5) / scale - spot.y) / k);
      const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      let d: Uint8ClampedArray;
      try {
        d = ctx.getImageData(px, py, 1, 1).data;
      } catch {
        return "privacy";
      }
      if (d[3] !== 0) blank = false;
      if (d[3] !== 255 || want.some((c, i) => Math.abs(d[i] - c) > 2)) return blank ? "device" : "privacy";
    }
    return "ok";
  }

  /** The PNG: drawn on a canvas at 2x (less past the browsers' safe size) once the fonts are in. */
  function makePng(input: ExportInput) {
    const size = exportSize(input.layout, footerWhat(input.file, input.chart));
    const fit = chooseExportScale(size.width, size.height);
    const png = new Promise<Blob>((resolve, reject) => {
      if (!fit) return reject(failure("too-big"));
      void document.fonts.ready.then(() => {
        const canvas = document.createElement("canvas");
        canvas.width = fit.width;
        canvas.height = fit.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(failure("device"));
        try {
          drawExport(ctx, input, fit.scale);
        } catch {
          return reject(failure("device"));
        }
        const read = readback(ctx, markSpot(input.layout), fit.scale);
        if (read !== "ok") return reject(failure(read));
        canvas.toBlob((b) => (b ? resolve(b) : reject(failure("device"))), "image/png");
      }, reject);
    });
    png.catch(() => {}); // each caller handles the failure; this keeps it from reading as unhandled
    return { png, fit };
  }
  const withScale = (text: string, fit: ReturnType<typeof chooseExportScale>) =>
    fit?.reduced ? `${text} The chart is too big for a 2x image, so this one is ${fit.scale}x.` : text;

  let busy = false;
  let makingTimer: ReturnType<typeof setTimeout> | undefined;
  /** One export at a time; "Making the PNG..." shows only when it takes a while. */
  function run(work: () => Promise<{ text: string; tone: "success" | "error" }>) {
    if (busy) return;
    busy = true;
    root.dataset.export = "busy";
    say("", "");
    makingTimer = setTimeout(() => say("Making the PNG...", "info"), LOADING_WORDS_MS);
    void work()
      .catch((e: unknown) => ({ text: failText(e), tone: "error" as const }))
      .then(({ text, tone }) => {
        busy = false;
        clearTimeout(makingTimer);
        root.dataset.export = "done";
        say(text, tone);
      });
  }

  function downloadPng() {
    const input = exportInput();
    if (!input) return;
    const name = exportFileName(input.file, input.chart.name, "png");
    const { png, fit } = makePng(input);
    run(() =>
      png.then((blob) => {
        downloadBlob(name, blob, { parent: linkParent() });
        return { text: withScale(`Downloading ${name}.`, fit), tone: "success" as const };
      }),
    );
  }

  function downloadSvg() {
    const input = exportInput();
    if (!input || busy) return;
    const name = exportFileName(input.file, input.chart.name, "svg");
    const xml = new XMLSerializer().serializeToString(exportSvg(input));
    downloadBlob(name, new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${xml}\n`], { type: "image/svg+xml" }), { parent: linkParent() });
    root.dataset.export = "done";
    say(`Downloading ${name}.`, "success");
  }

  function copyImage() {
    const input = exportInput();
    if (!input || busy) return;
    const { png, fit } = makePng(input);
    // The write starts in this click (the user's activation), holding the PNG still being made.
    let written: Promise<void>;
    try {
      written = navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    } catch (e) {
      written = Promise.reject(e);
    }
    run(() =>
      written.then(
        () => ({ text: withScale("Copied the image.", fit), tone: "success" as const }),
        // A refused write with a good PNG is the clipboard's refusal; a failed PNG says why.
        () => png.then(() => ({ text: "Couldn't copy the image. Use Download PNG instead.", tone: "error" as const })),
      ),
    );
  }

  menuButton(exportButton, "Export", () => {
    const items: MenuItem[] = [
      { label: "Download PNG", icon: "image", run: downloadPng },
      { label: "Download SVG", icon: "download-simple", run: downloadSvg },
    ];
    if (canCopyImages(globalThis)) items.push({ label: "Copy image", icon: "copy", run: copyImage });
    items.push(
      { label: "Print-safe light", checked: exportChoice === "print", separatorBefore: true, run: () => (exportChoice = "print") },
      { label: "Match the editor", checked: exportChoice === "match", run: () => (exportChoice = "match") },
    );
    return items;
  });

  // ---------------------------------------------------------------- the run trace
  // A run of the file on screen: its trace goes on the chart now (no new chart is needed: the run
  // is of the text the chart shows, or lastRun finds nothing and the chart stays plain).
  // Off screen, the chart is drawn anyway (prepareSteps): the stepper and the code's counts need it.
  onRun((fileId) => {
    if (!visible) {
      if (fileId === host.file()?.id) prepareSteps();
      return;
    }
    if (fileId !== shown?.id || root.dataset.state !== "ready") return;
    drawChosen();
  });
  function prepareSteps() {
    if (visible) return;
    // Drawn off screen at full size; setVisible fits it when it is shown.
    void draw();
  }

  // ---------------------------------------------------------------- what the workbench calls
  setState("none", "Open a C, C++ or Python file to see its flowchart.");
  return {
    setVisible(on) {
      visible = on;
      if (!on) return clearTimeout(redrawTimer);
      if (stale || !shown) void draw();
      else if (fitting) fit();
    },
    fileChanged() {
      schedule(0);
    },
    docChanged() {
      // The trace was of the text before this edit: hidden at once (one attribute; flowchart.css),
      // dropped by the redraw.
      if (root.dataset.trace === "shown") root.dataset.trace = "stale";
      // The step shown goes with it.
      unpaint();
      schedule(REDRAW_MS);
    },
    caretMoved() {
      markCaret(true);
    },
    prepareSteps,
  };
}
