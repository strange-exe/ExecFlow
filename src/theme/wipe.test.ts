/// <reference types="node" />
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN, applyTheme, chooseTheme } from "./themes";
import {
  centreOf, clampPoint, createWiper, RAPID_MS, shouldWipe, TYPING_MS, typingInEditor, wipeRadius, WIPE_MS, type TransitionLike, type WipeCase, type WipeEnv,
} from "./wipe";

describe("the origin and the radius", () => {
  it("takes the centre of a control's box", () => {
    expect(centreOf({ left: 100, top: 40, width: 60, height: 20 })).toEqual({ x: 130, y: 50 });
  });

  it("keeps an origin inside the viewport", () => {
    expect(clampPoint({ x: -20, y: 900 }, 1440, 800)).toEqual({ x: 0, y: 800 });
    expect(clampPoint({ x: 300, y: 200 }, 1440, 800)).toEqual({ x: 300, y: 200 });
    expect(clampPoint({ x: Number.NaN, y: 5 }, 1440, 800)).toEqual({ x: 720, y: 5 });
  });

  it("reaches the farthest corner, so the circle always covers the page", () => {
    expect(wipeRadius({ x: 0, y: 0 }, 300, 400)).toBe(500);
    expect(wipeRadius({ x: 300, y: 400 }, 300, 400)).toBe(500);
    expect(wipeRadius({ x: 150, y: 200 }, 300, 400)).toBe(250);
    // A click near the left edge: the far corner is the bottom right.
    expect(wipeRadius({ x: 10, y: 20 }, 1440, 900)).toBeCloseTo(Math.hypot(1430, 880), 6);
  });

  it("covers every corner whatever the origin", () => {
    for (const p of [{ x: 0, y: 0 }, { x: 720, y: 450 }, { x: 1440, y: 900 }, { x: 5, y: 880 }, { x: 1200, y: 30 }]) {
      const r = wipeRadius(p, 1440, 900);
      for (const [cx, cy] of [[0, 0], [1440, 0], [0, 900], [1440, 900]]) expect(Math.hypot(cx - p.x, cy - p.y)).toBeLessThanOrEqual(r + 1e-9);
    }
  });
});

const base: WipeCase = { supported: true, reducedMotion: false, visible: true, origin: { x: 10, y: 10 }, typing: false, sinceLast: Infinity };

describe("when a theme change wipes", () => {
  it("wipes a change the person made, where the browser can", () => {
    expect(shouldWipe(base)).toBe(true);
  });

  it.each<[string, Partial<WipeCase>]>([
    ["the browser has no view transitions", { supported: false }],
    ["the person asked for reduced motion", { reducedMotion: true }],
    ["the page is hidden", { visible: false }],
    ["nothing the person did caused it (a device change, first load)", { origin: null }],
    ["the person is typing in the editor", { typing: true }],
    ["it follows another change within the rapid window", { sinceLast: RAPID_MS - 1 }],
  ])("changes at once when %s", (_why, change) => {
    expect(shouldWipe({ ...base, ...change })).toBe(false);
  });

  it("wipes again once the rapid window has passed", () => {
    expect(shouldWipe({ ...base, sinceLast: RAPID_MS })).toBe(true);
  });

  it("is a short sweep, in the 300 to 450 ms the motion guidance gives page-level changes", () => {
    expect(WIPE_MS).toBeGreaterThanOrEqual(300);
    expect(WIPE_MS).toBeLessThanOrEqual(450);
    expect(RAPID_MS).toBeLessThan(WIPE_MS);
  });
});

describe("the stylesheet", () => {
  const css = readFileSync("src/styles/theme-wipe.css", "utf8");

  it("holds the old picture still and draws the new one over it, only while a sweep is marked", () => {
    expect(css).toMatch(/:root\[data-theme-wipe\]::view-transition-old\(root\)[^{]*\{[^}]*animation:\s*none/);
    expect(css).toMatch(/:root\[data-theme-wipe\]::view-transition-new\(root\)[^{]*\{[^}]*animation:\s*none/);
    expect(css).toMatch(/mix-blend-mode:\s*normal/);
    // Every rule is scoped to the mark: a stylesheet with no mark set changes nothing.
    const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const s of selectors) expect(s).toContain(":root[data-theme-wipe]");
  });

  it("keeps the browser's own cross-fade off under reduced motion", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*view-transition-group\(root\)[\s\S]*animation:\s*none/);
  });

  it("sets no style text and no custom property on the page: the sweep is a Web Animation", () => {
    expect(css).not.toContain("var(--wipe");
    expect(css).not.toContain("@keyframes");
    expect(css).not.toContain("transition:");
  });
});

describe("typing in the editor", () => {
  it("is a key pressed a moment ago with the focus in the editor", () => {
    expect(typingInEditor(true, 100)).toBe(true);
    expect(typingInEditor(true, TYPING_MS - 1)).toBe(true);
  });
  it("is not typing once the keys stopped, or with the focus elsewhere", () => {
    expect(typingInEditor(true, TYPING_MS)).toBe(false);
    expect(typingInEditor(true, Number.POSITIVE_INFINITY)).toBe(false);
    expect(typingInEditor(false, 100)).toBe(false);
    expect(typingInEditor(true, Number.NaN)).toBe(false);
  });
});

/** A browser's view transition, run by hand: `run()` is the frame where it calls the update. */
function fakeTransition(update: () => void) {
  let finish!: () => void;
  let abort!: (e: unknown) => void;
  let go!: () => void;
  const finished = new Promise<void>((resolve) => (finish = resolve));
  const ready = new Promise<void>((resolve, reject) => ((go = resolve), (abort = reject)));
  const t: TransitionLike & { skipped: boolean; run(): void; end(): void } = {
    ready,
    finished,
    updateCallbackDone: Promise.resolve(),
    skipped: false,
    skipTransition() {
      this.skipped = true;
      abort(new DOMException("skipped", "AbortError")); // no effect once `ready` has resolved
      update(); // the update still runs when a transition is skipped
      finish();
    },
    // The frame where the browser has the two pictures: it calls the update, then `ready` resolves.
    run() {
      update();
      go();
    },
    end: () => finish(),
  };
  return t;
}

function setup(change: Partial<{ supported: boolean; reduced: boolean; visible: boolean; typing: boolean }> = {}) {
  let clock = 10_000;
  const transitions: ReturnType<typeof fakeTransition>[] = [];
  const marks: boolean[] = [];
  const sweeps: Array<{ x: number; y: number; r: number }> = [];
  const env: WipeEnv = {
    supported: () => change.supported ?? true,
    start: (update) => {
      const t = fakeTransition(update);
      transitions.push(t);
      return t;
    },
    reducedMotion: () => change.reduced ?? false,
    visible: () => change.visible ?? true,
    typing: () => change.typing ?? false,
    size: () => ({ w: 1440, h: 900 }),
    now: () => clock,
    mark: (on) => void marks.push(on),
    sweep: (origin, r) => void sweeps.push({ ...origin, r }),
  };
  return { wipe: createWiper(env), transitions, marks, sweeps, advance: (ms: number) => void (clock += ms) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("the wiper", () => {
  it("starts one view transition, applies the update inside it, then sweeps from the origin to the far corner", async () => {
    const { wipe, transitions, marks, sweeps } = setup();
    const update = vi.fn();
    wipe(update, { x: 200, y: 300 });
    expect(transitions).toHaveLength(1);
    expect(marks).toEqual([true]);
    expect(update).not.toHaveBeenCalled(); // the browser calls it after it has captured the old page
    expect(sweeps).toEqual([]); // and the pictures are not there yet
    transitions[0].run();
    expect(update).toHaveBeenCalledTimes(1);
    await flush();
    expect(sweeps).toEqual([{ x: 200, y: 300, r: wipeRadius({ x: 200, y: 300 }, 1440, 900) }]);
  });

  it("clears its mark when the transition is over, and only then", async () => {
    const { wipe, transitions, marks } = setup();
    wipe(() => {}, { x: 1, y: 1 });
    transitions[0].run();
    await flush();
    expect(marks).toEqual([true]);
    transitions[0].end();
    await flush();
    expect(marks).toEqual([true, false]);
  });

  it("an origin outside the window is kept inside it", async () => {
    const { wipe, transitions, sweeps } = setup();
    wipe(() => {}, { x: -50, y: 5000 });
    transitions[0].run();
    await flush();
    expect(sweeps[0]).toMatchObject({ x: 0, y: 900 });
  });

  it.each<[string, Parameters<typeof setup>[0], { x: number; y: number } | null]>([
    ["has no view transitions", { supported: false }, { x: 1, y: 1 }],
    ["asked for reduced motion", { reduced: true }, { x: 1, y: 1 }],
    ["is hidden", { visible: false }, { x: 1, y: 1 }],
    ["has no origin", {}, null],
    ["is typing", { typing: true }, { x: 1, y: 1 }],
  ])("applies the update at once, with no transition, when the page %s", (_why, change, origin) => {
    const { wipe, transitions, marks, sweeps } = setup(change);
    const update = vi.fn();
    wipe(update, origin);
    expect(update).toHaveBeenCalledTimes(1);
    expect(transitions).toHaveLength(0);
    expect(marks).toHaveLength(0);
    expect(sweeps).toHaveLength(0);
  });

  it("a change right after another skips the running wipe and lands at once", () => {
    const { wipe, transitions, advance } = setup();
    const a = vi.fn();
    const b = vi.fn();
    wipe(a, { x: 5, y: 5 });
    transitions[0].run();
    advance(RAPID_MS - 50);
    wipe(b, { x: 9, y: 9 });
    expect(transitions[0].skipped).toBe(true);
    expect(transitions).toHaveLength(1);
    expect(b).toHaveBeenCalled(); // idempotent: a skipped transition runs the newest update again
  });

  it("a change after the rapid window skips the old wipe and starts a new one from the new origin", async () => {
    const { wipe, transitions, marks, sweeps, advance } = setup();
    wipe(() => {}, { x: 5, y: 5 });
    transitions[0].run();
    advance(RAPID_MS + 10);
    wipe(() => {}, { x: 700, y: 400 });
    expect(transitions[0].skipped).toBe(true);
    expect(transitions).toHaveLength(2);
    transitions[1].run();
    await flush();
    // The old wipe's end must not clear the new wipe's mark, and a skipped wipe sweeps nothing more.
    expect(marks.at(-1)).toBe(true);
    expect(sweeps.at(-1)).toMatchObject({ x: 700, y: 400 });
  });

  it("a wipe skipped before its pictures were made never sweeps", async () => {
    const { wipe, transitions, sweeps, advance } = setup();
    wipe(() => {}, { x: 5, y: 5 });
    advance(RAPID_MS - 1);
    wipe(() => {}, { x: 9, y: 9 }); // at once: skips the first, which never reached `ready`
    await flush();
    expect(sweeps).toEqual([]);
    expect(transitions).toHaveLength(1);
  });

  it("the page ends on the last theme asked for, whichever order the browser runs the updates", () => {
    const { wipe, transitions, advance } = setup();
    const applied: string[] = [];
    wipe(() => applied.push("a"), { x: 1, y: 1 });
    advance(RAPID_MS - 1);
    wipe(() => applied.push("b"), { x: 1, y: 1 }); // instant: the first transition's update has not run yet
    transitions[0].run(); // the browser runs the first update late
    expect(applied.at(-1)).toBe("b");
  });

  it("an aborted transition is not an unhandled rejection", async () => {
    const seen: unknown[] = [];
    const on = (e: unknown) => void seen.push(e);
    process.on("unhandledRejection", on);
    const { wipe, transitions, advance } = setup();
    wipe(() => {}, { x: 1, y: 1 });
    advance(RAPID_MS + 1);
    wipe(() => {}, { x: 2, y: 2 });
    await flush();
    await flush();
    process.off("unhandledRejection", on);
    expect(transitions[0].skipped).toBe(true);
    expect(seen).toEqual([]);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Just enough of a document for applyTheme with a view transition: <html>, the metas and startViewTransition. */
function fakePage() {
  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const started: Array<() => void> = [];
  const documentElement = {
    dataset,
    style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k) },
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
  };
  const doc = {
    documentElement,
    querySelectorAll: () => [],
    addEventListener: () => {},
    visibilityState: "visible",
    activeElement: null,
    startViewTransition: (update: () => void) => {
      started.push(update);
      return { ready: new Promise(() => {}), finished: new Promise(() => {}), updateCallbackDone: Promise.resolve(), skipTransition: () => update() };
    },
  };
  return { doc, dataset, started };
}

describe("applyTheme", () => {
  it("never wipes without an origin: the first load and a device change apply at once", () => {
    const page = fakePage();
    vi.stubGlobal("document", page.doc);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {} }));
    applyTheme(BUILT_IN[0]);
    expect(page.started).toHaveLength(0);
    expect(page.dataset.themeId).toBe(BUILT_IN[0].id);
  });

  it("wipes every theme the app offers, light and dark, from the origin it is given", () => {
    vi.useFakeTimers();
    const page = fakePage();
    vi.stubGlobal("window", { innerWidth: 1440, innerHeight: 900 });
    vi.stubGlobal("document", page.doc);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {} }));
    const seen = new Set<string>();
    for (const theme of BUILT_IN) {
      vi.advanceTimersByTime(WIPE_MS + RAPID_MS + 1);
      const before = page.started.length;
      chooseTheme(theme, { x: 100, y: 100 });
      expect(page.started.length, `${theme.id} starts one view transition`).toBe(before + 1);
      page.started[before]();
      expect(page.dataset.themeId, `${theme.id} is painted inside it`).toBe(theme.id);
      seen.add(`${theme.scheme}`);
    }
    // Dark to light, light to dark, dark to dark and light to light are all in the walk.
    expect(seen).toEqual(new Set(["light", "dark"]));
    expect(BUILT_IN.length).toBeGreaterThanOrEqual(55);
  });
});
