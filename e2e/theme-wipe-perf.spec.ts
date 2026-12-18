// A lab measurement of the theme wipe, not a gate: Chromium only, at 4x CPU slowdown (CDP
// Emulation.setCPUThrottlingRate, as speed.spec.ts), run on request with WIPE_PERF=1, alone
// (--workers=1), so it never flakes a normal run and nothing else loads the machine.
//
// Settings is open over a 300-line file, as in the product. Eight theme changes alternate between
// two modes: "wipe" (the sweep) and "instant" (prefers-reduced-motion: the same change with no
// sweep), so what the sweep adds is the difference between the two, and "idle" windows of the same
// length give the machine's own frame rate. For each change, over 1100 ms after the press:
//   - the main thread's frames (requestAnimationFrame deltas),
//   - long tasks and long animation frames that start inside the window,
//   - main-thread task time, layout and style recalculation counts (CDP Performance.getMetrics),
//   - the compositor's frames, from a Chromium trace: DirectRenderer::DrawRenderPass between two
//     performance.mark()s (blink.user_timing), and the longest gap between two of them.
// Headless Chromium here draws with the software renderer (SoftwareRenderer::DoDrawQuad in the
// trace): the compositor's frames are drawn on the CPU, which a browser with a GPU does not do, so
// the compositor numbers are a pessimistic bound. Output: .claude/verify/theme-wipe/perf-<rate>x.json.
import type { Page } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, importFiles, openApp, openFromTree, test } from "./helpers";

test.use({ serviceWorkers: "block" });
test.skip(!process.env.WIPE_PERF, "a lab measurement: run with WIPE_PERF=1");

const OUT = join(process.cwd(), ".claude", "verify", "theme-wipe");
const RATE = Number(process.env.WIPE_RATE ?? 4);
const WINDOW_MS = 1100;

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => Math.round((s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0) * 10) / 10;
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: at(1), over34: s.filter((x) => x > 34).length, over100: s.filter((x) => x > 100).length };
};
const median = (xs: number[]) => stats(xs).p50;

async function metrics(cdp: Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>>) {
  const { metrics } = (await cdp.send("Performance.getMetrics")) as { metrics: { name: string; value: number }[] };
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

type Mode = "wipe" | "instant" | "idle";
interface Run { mode: Mode; i: number; t0: number; t1: number; layouts: number; recalcs: number; taskMs: number; layoutMs: number; scriptMs: number; sweepMs: number | null; animated: boolean }

test("the sweep holds its frame rate under a 4x CPU slowdown", async ({ page, browser, browserName }) => {
  test.skip(browserName !== "chromium", "CDP and Chromium tracing");
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  const code = Array.from({ length: 300 }, (_, i) => `def f${i}(a, b):\n    return [a * ${i}, b + ${i}, "line ${i}"]\n`).join("\n");
  await importFiles(page, [{ name: "main.py", text: code }]);
  await openFromTree(page, "main.py");
  await page.locator("#settings-button").click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.locator("input[name=theme]:checked")).toBeFocused();

  await page.evaluate(() => {
    type Perf = { frames: number[]; tasks: number[]; loaf: number[]; sweeps: { t0: number; t1: number; animated: boolean }[] };
    const w = window as unknown as { __perf: Perf };
    w.__perf = { frames: [], tasks: [], loaf: [], sweeps: [] };
    for (const [type, into] of [["longtask", w.__perf.tasks], ["long-animation-frame", w.__perf.loaf]] as const) {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) into.push(e.startTime, e.duration);
        }).observe({ type, buffered: false });
      } catch {
        // not offered by this build
      }
    }
    let last = 0;
    const tick = (now: number) => {
      if (last) w.__perf.frames.push(now, now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const root = document.documentElement;
    let open: { t0: number; t1: number; animated: boolean } | null = null;
    new MutationObserver(() => {
      const on = root.hasAttribute("data-theme-wipe");
      if (on && !open) {
        open = { t0: performance.now(), t1: 0, animated: false };
        w.__perf.sweeps.push(open);
        const entry = open;
        const look = () => {
          if (document.getAnimations().some((a) => a.id === "theme-wipe")) entry.animated = true;
          else if (root.hasAttribute("data-theme-wipe")) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      } else if (!on && open) {
        open.t1 = performance.now();
        open = null;
      }
    }).observe(root, { attributes: true, attributeFilter: ["data-theme-wipe"] });
  });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const tracePath = join(OUT, "wipe-trace.json");
  mkdirSync(OUT, { recursive: true });
  await browser.startTracing(page, { path: tracePath, categories: ["cc", "viz", "blink.user_timing"] });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });

  const themes = ["dracula", "github-light", "tokyo-night", "gruvbox-light", "slate-dark", "catppuccin-latte", "nord", "solarized-light"];
  const runs: Run[] = [];
  let at = 0;
  for (let i = 0; i < 8; i++) {
    for (const mode of ["wipe", "instant", "idle"] as const) {
      await page.emulateMedia({ reducedMotion: mode === "instant" ? "reduce" : "no-preference" });
      await page.waitForTimeout(600);
      const before = await metrics(cdp);
      const sweepsBefore = await page.evaluate(() => (window as unknown as { __perf: { sweeps: unknown[] } }).__perf.sweeps.length);
      const t0 = await page.evaluate((m) => (performance.mark(`s:${m}`), performance.now()), `${mode}:${i}`);
      if (mode !== "idle") await dialog.locator(`[data-theme-option="${themes[at++ % themes.length]}"]`).click();
      await page.waitForTimeout(WINDOW_MS);
      const t1 = await page.evaluate((m) => (performance.mark(`e:${m}`), performance.now()), `${mode}:${i}`);
      const after = await metrics(cdp);
      const sweep = await page.evaluate((n) => (window as unknown as { __perf: { sweeps: { t0: number; t1: number; animated: boolean }[] } }).__perf.sweeps[n] ?? null, sweepsBefore);
      runs.push({
        mode, i, t0, t1,
        layouts: after.LayoutCount - before.LayoutCount,
        recalcs: after.RecalcStyleCount - before.RecalcStyleCount,
        taskMs: (after.TaskDuration - before.TaskDuration) * 1000,
        layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
        scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
        sweepMs: sweep && mode === "wipe" ? sweep.t1 - sweep.t0 : null,
        animated: Boolean(sweep?.animated),
      });
    }
  }
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await browser.stopTracing();

  const perf = await page.evaluate(() => (window as unknown as { __perf: { frames: number[]; tasks: number[]; loaf: number[] } }).__perf);
  const within = (arr: number[], a: number, b: number) => {
    const out: number[] = [];
    for (let k = 0; k < arr.length; k += 2) if (arr[k] >= a && arr[k] <= b) out.push(arr[k + 1]);
    return out;
  };

  // The compositor's frames inside each window, by the user-timing marks' own trace clock.
  const trace = JSON.parse(readFileSync(tracePath, "utf8")) as { traceEvents: { name: string; ts: number; ph: string }[] };
  const markAt = new Map<string, number>();
  for (const e of trace.traceEvents) if (e.name.startsWith("s:") || e.name.startsWith("e:")) markAt.set(e.name, e.ts / 1000);
  const draws = trace.traceEvents.filter((e) => e.name === "DirectRenderer::DrawRenderPass").map((e) => e.ts / 1000).sort((a, b) => a - b);
  const compositor = (mode: Mode) => {
    const counts: number[] = [];
    const gaps: number[] = [];
    for (const r of runs.filter((x) => x.mode === mode)) {
      const a = markAt.get(`s:${mode}:${r.i}`);
      const b = markAt.get(`e:${mode}:${r.i}`);
      if (a === undefined || b === undefined) continue;
      const inside = draws.filter((t) => t >= a && t <= b);
      counts.push(inside.length);
      for (let k = 1; k < inside.length; k++) gaps.push(inside[k] - inside[k - 1]);
    }
    return { windows: counts.length, drawsPerWindow: median(counts), gapMs: stats(gaps) };
  };

  const summary = (mode: Mode) => {
    const rs = runs.filter((r) => r.mode === mode);
    const frames = rs.flatMap((r) => within(perf.frames, r.t0, r.t1));
    const tasks = rs.flatMap((r) => within(perf.tasks, r.t0, r.t1));
    const loaf = rs.flatMap((r) => within(perf.loaf, r.t0, r.t1));
    return {
      changes: rs.length,
      mainThreadFrameMs: stats(frames),
      longTasks: { count: tasks.length / 1, totalMsPerChange: Math.round(tasks.reduce((s, x) => s + x, 0) / rs.length) , longestMs: Math.round(Math.max(0, ...tasks)) },
      longAnimationFrames: { count: loaf.length, longestMs: Math.round(Math.max(0, ...loaf)) },
      mainThreadTaskMsPerChange: median(rs.map((r) => r.taskMs)),
      layoutsPerChange: median(rs.map((r) => r.layouts)),
      styleRecalcsPerChange: median(rs.map((r) => r.recalcs)),
      layoutMsPerChange: median(rs.map((r) => r.layoutMs)),
      scriptMsPerChange: median(rs.map((r) => r.scriptMs)),
      compositor: compositor(mode),
    };
  };
  const result = {
    rate: RATE,
    windowMs: WINDOW_MS,
    note: "headless Chromium draws with the software renderer (compositor numbers are a pessimistic bound)",
    sweepAttributeMs: stats(runs.filter((r) => r.mode === "wipe").map((r) => r.sweepMs ?? 0)),
    sweepsThatRanTheAnimation: runs.filter((r) => r.mode === "wipe" && r.animated).length,
    wipe: summary("wipe"),
    instant: summary("instant"),
    idle: summary("idle"),
  };
  writeFileSync(join(OUT, `perf-${RATE}x.json`), JSON.stringify(result, null, 2));
  test.info().annotations.push({ type: "perf", description: JSON.stringify(result) });
  expect(runs.filter((r) => r.mode === "wipe")).toHaveLength(8);
});
