// Save as PDF's flowcharts, the page side (src/flowchart/print-charts.ts has the rules): a lazy
// chunk the print dialog imports only when the "Flowchart" option is on, so neither the first visit
// nor a PDF without charts loads any of it. It starts a flowchart worker of its own (the view's
// worker serves the chart on screen, and a print request would supersede its requests), asks it for
// every chart of the chosen files one by one, and stops it when done or when the student chooses
// "Print without flowcharts" or Cancel (the request in flight then settles as superseded, and every
// chart not yet drawn says it was skipped). Offline, the worker and its parser files come from the
// service worker's caches once a chart has been drawn online.
import type { PrintColours } from "../core/print";
import { createFlowchartClient } from "../flowchart/client";
import { lookFrom } from "../flowchart/export";
import { chartFigures, collectCharts, newCollect } from "../flowchart/print-charts";

export interface ChartRun {
  /** Per file, in the order given: the nodes to print after its code. */
  readonly done: Promise<HTMLElement[][]>;
  /** Stops asking: what is left prints without its chart, with a sentence. */
  stop(): void;
}

/** `css`: the computed style of an element under the theme (its tokens and fonts). */
export function printCharts(files: readonly { path: string; text: string }[], colours: PrintColours, css: CSSStyleDeclaration): ChartRun {
  const client = createFlowchartClient();
  let stopped = false;
  const ctx = newCollect(client, () => stopped);
  const look = lookFrom(css, colours === "theme" ? "match" : "print");
  const done = (async () => {
    try {
      const out: HTMLElement[][] = [];
      for (const f of files) out.push(chartFigures(await collectCharts(ctx, f.path, f.text), f.path, look, document));
      return out;
    } finally {
      client.dispose();
    }
  })();
  return {
    done,
    stop() {
      stopped = true;
      client.dispose();
    },
  };
}
