// The theme wipe: when a person changes the theme, the new colours spread across the page from the
// control they used, as one sweep (the "dark mode reveal"). It is the View Transitions API
// (document.startViewTransition, same document): the browser keeps a picture of the old page, the
// update paints the new theme, and a Web Animation clips the new picture with a growing circle
// (theme-wipe.css holds the rest). Only clip-path moves, on the compositor; no layout, no per-frame script.
//
// Where it runs is decided here, once, for every theme: applyTheme (themes.ts) hands its painting to
// wipe() when it is given an origin. A change with no origin (the first load, "match device" following
// the system) is painted at once: nobody asked for it, and a sweep across a page someone is reading or
// typing in would be noise. Everything else that can go wrong also ends in "at once": a browser
// without the API (Firefox before 144), prefers-reduced-motion, a hidden page, typing in the editor,
// and a change that follows another within RAPID_MS (arrowing through the picker).

export interface Point {
  x: number;
  y: number;
}

/** The sweep's length: a page-level change, 300 to 450 ms (the design standard's 350 to 500 ms for page-level motion, a little shorter). */
export const WIPE_MS = 400;
/** An ease-in-out with a soft end: the edge crosses the page, it doesn't lunge and stop. */
export const WIPE_EASE = "cubic-bezier(0.45, 0, 0.15, 1)";
/** A change this soon after the last one is painted at once, so arrowing through themes never queues sweeps. */
export const RAPID_MS = 250;
/** A key pressed this recently, with the focus in the editor, is typing. */
export const TYPING_MS = 2000;

export function centreOf(r: { left: number; top: number; width: number; height: number }): Point {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** An origin inside the viewport (a click can't be outside it, a rect can); a bad number becomes the middle. */
export function clampPoint(p: Point, width: number, height: number): Point {
  const fit = (v: number, max: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : max / 2);
  return { x: fit(p.x, width), y: fit(p.y, height) };
}

/** The distance to the farthest corner: a circle this big, from `p`, covers the whole viewport. */
export function wipeRadius(p: Point, width: number, height: number): number {
  return Math.hypot(Math.max(p.x, width - p.x), Math.max(p.y, height - p.y));
}

export function typingInEditor(inEditor: boolean, sinceKey: number): boolean {
  return inEditor && sinceKey < TYPING_MS;
}

export interface WipeCase {
  /** The browser has document.startViewTransition. */
  supported: boolean;
  reducedMotion: boolean;
  visible: boolean;
  /** Where the person acted, or null when nothing they did caused the change. */
  origin: Point | null;
  typing: boolean;
  /** Milliseconds since the last theme change (Infinity for the first). */
  sinceLast: number;
}

export function shouldWipe(c: WipeCase): boolean {
  return c.supported && !c.reducedMotion && c.visible && c.origin !== null && !c.typing && c.sinceLast >= RAPID_MS;
}

/** The part of a ViewTransition the wiper uses. */
export interface TransitionLike {
  ready: Promise<unknown>;
  finished: Promise<unknown>;
  updateCallbackDone: Promise<unknown>;
  skipTransition(): void;
}

export interface WipeEnv {
  supported(): boolean;
  start(update: () => void): TransitionLike;
  reducedMotion(): boolean;
  visible(): boolean;
  typing(): boolean;
  size(): { w: number; h: number };
  now(): number;
  /** Marks <html> while a sweep runs (theme-wipe.css scopes its rules to it), and clears the mark. */
  mark(on: boolean): void;
  /** Grows a circle of radius `r` from `origin` over the new picture, once the browser has made the pictures. */
  sweep(origin: Point, r: number): void;
}

export type Wipe = (update: () => void, origin: Point | null) => void;

/**
 * `update` paints the new theme and can run more than once (it is idempotent). With an origin and
 * nothing against it, it runs inside a view transition; otherwise now.
 */
export function createWiper(env: WipeEnv): Wipe {
  let latest: () => void = () => {};
  let active: TransitionLike | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;

  return (update, origin) => {
    const now = env.now();
    const sinceLast = now - lastAt;
    lastAt = now;
    // A skipped transition still calls its update, and the browser may call it after a newer change
    // was painted: every update paints the newest theme asked for, so the page always ends on it.
    latest = update;
    const { w, h } = env.size();
    const point = origin ? clampPoint(origin, w, h) : null;
    const go = shouldWipe({
      supported: env.supported(), reducedMotion: env.reducedMotion(), visible: env.visible(), origin: point, typing: env.typing(), sinceLast,
    });
    if (active) {
      const old = active;
      active = null;
      old.skipTransition();
      if (!go) env.mark(false);
    }
    if (!go || !point) {
      update();
      return;
    }
    env.mark(true);
    let t: TransitionLike;
    try {
      t = env.start(() => latest());
    } catch {
      env.mark(false);
      update();
      return;
    }
    active = t;
    const r = wipeRadius(point, w, h);
    // A skipped transition rejects `ready` with an AbortError; the page still ends on the new theme.
    t.ready.then(() => active === t && env.sweep(point, r), () => {});
    t.updateCallbackDone.catch(() => {});
    void t.finished.finally(() => {
      if (active !== t) return;
      active = null;
      env.mark(false);
    });
  };
}

let lastKeyAt = Number.NEGATIVE_INFINITY;
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("keydown", () => void (lastKeyAt = performance.now()), { capture: true, passive: true });
}

/** The sweep's animation while it runs. */
let running: Animation | null = null;

const browserEnv: WipeEnv = {
  supported: () => typeof document !== "undefined" && typeof document.startViewTransition === "function",
  start: (update) => document.startViewTransition(update),
  reducedMotion: () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  visible: () => document.visibilityState === "visible",
  typing: () => typingInEditor(Boolean(document.activeElement?.closest?.(".cm-editor")), performance.now() - lastKeyAt),
  size: () => ({ w: window.innerWidth, h: window.innerHeight }),
  now: () => performance.now(),
  mark(on) {
    const root = document.documentElement;
    // The animation of the sweep before it: its pictures are gone once a transition ends, and a
    // finished animation with a fill would stay on <html> otherwise.
    running?.cancel();
    running = null;
    if (on) root.setAttribute("data-theme-wipe", "running");
    else root.removeAttribute("data-theme-wipe");
  },
  sweep(origin, r) {
    // The Web Animations API, not a style attribute or custom properties on <html>: the CSP forbids
    // inline styles, and custom properties driving a CSS keyframe made every frame slow at 4x
    // slowdown (p95 main-thread frame 350 ms against 83 ms with this animation).
    const at = `at ${Math.round(origin.x)}px ${Math.round(origin.y)}px`;
    try {
      running = document.documentElement.animate(
        { clipPath: [`circle(0px ${at})`, `circle(${Math.ceil(r)}px ${at})`] },
        { id: "theme-wipe", duration: WIPE_MS, easing: WIPE_EASE, fill: "both", pseudoElement: "::view-transition-new(root)" },
      );
    } catch {
      // A browser that can't animate this picture shows the new page at once: the theme is right either way.
    }
  },
};

/** The wiper the app uses; the first change in a visit has no earlier one to follow. */
export const wipe: Wipe = createWiper(browserEnv);
