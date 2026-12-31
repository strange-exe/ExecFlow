// The Lightbox's glass, per theme (editor redesign "A. Lightbox", the owner's pick 2026-12-31;
// previews and the evaluation in .redesign/). Two soft lights sit behind the workbench, mixed from
// the theme's own action and focus colours, and the panels are the theme's --surface at a strength
// (alpha) over them: --glass-a for the panes (files, code, output, chart), --glass-a2 for the bars
// (top bar, status bar, the phone's dock), more opaque.
//
// Glass changes what every colour is read against, so a theme's colours, tuned on solid grounds, can
// fall short over a light (about half of the shipped themes did at the designed strength). The
// theme's colours are never moved for it: the glass is made more opaque instead, two points at a
// time, until every pair that passes on the theme's solid surface also passes on the glass, over the
// plain ground and over both lights. A theme that needs it all the way gets solid panels (alpha 1),
// exactly its pre-redesign surface, and only its lights still show between the panels. glass.test.ts checks every built-in theme; custom themes take the
// same path at run time (themes.ts).

import { contrast, over, type Palette } from "./contrast";
import type { Scheme } from "./palettes";

export interface Glass {
  /** The panes' strength: --surface at this alpha over the ground and the lights. */
  a: number;
  /** The bars' strength (never under `a`). */
  a2: number;
  /** The light behind the chart's side (the theme's action colour, mixed into its ground). */
  lightA: string;
  /** The lamp at the upper left (the theme's focus colour, mixed into its ground). */
  lightB: string;
}

/** The designed strengths, Electric Blue's (the About page's glass levels). */
export const GLASS_DEFAULT: Record<Scheme, { a: number; a2: number; lightA: number; lightB: number }> = {
  light: { a: 0.62, a2: 0.84, lightA: 0.3, lightB: 0.2 },
  dark: { a: 0.55, a2: 0.86, lightA: 0.3, lightB: 0.24 },
};

/** Read as text on the glass: 4.5:1 (WCAG 1.4.3). */
const TEXT = [
  "text", "text-secondary", "text-muted", "gutter-text", "terminal-fg", "link", "input-echo",
  "danger", "warning", "success", "info",
  "syn-keyword", "syn-string", "syn-number", "syn-comment", "syn-function",
  "syn-type", "syn-variable", "syn-operator", "syn-macro", "syn-punctuation",
] as const;
/** Control edges, rings and fills on the glass: 3:1 (WCAG 1.4.11). */
const UI = ["border-strong", "focus", "action", "location"] as const;
/** On a chosen row (the --list-selected band over the glass). */
const ON_ROW = ["text", "text-secondary"] as const;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** A #rrggbb or #rrggbbaa band laid over `base`. */
function band(base: string, color: string): string {
  if (color.length === 9) return over(base, color.slice(0, 7), parseInt(color.slice(7), 16) / 255);
  return color;
}

/** Every pair that falls short on this glass, as "name on level over ground: ratio" (empty: all pass). */
export function glassFailures(p: Palette, g: Glass): string[] {
  return shortfalls(p, g).map((f) => `${f.pair} over ${f.where}: ${f.ratio.toFixed(2)}`);
}

/**
 * The pairs this glass breaks that the theme's own solid surface keeps: what the redesign adds. A
 * pair a theme already misses on its solid surface (a few palette themes' accents) is no reason to
 * take its glass away, since no strength of glass could mend it.
 */
export function glassRegressions(p: Palette, g: Glass): string[] {
  const solid = new Set(shortfalls(p, { a: 1, a2: 1, lightA: p.bg, lightB: p.bg }).map((f) => f.pair));
  return shortfalls(p, g).filter((f) => !solid.has(f.pair)).map((f) => `${f.pair} over ${f.where}: ${f.ratio.toFixed(2)}`);
}

function shortfalls(p: Palette, g: Glass): { pair: string; where: string; ratio: number }[] {
  const colors = p as Record<string, string | undefined>;
  const grounds: [string, string][] = [["ground", p.bg], ["light A", g.lightA], ["light B", g.lightB]];
  const out: { pair: string; where: string; ratio: number }[] = [];
  for (const [where, ground] of grounds) {
    for (const [level, alpha] of [["pane", g.a], ["bar", g.a2]] as const) {
      const glass = over(ground, p.surface, alpha);
      const check = (name: string, bg: string, min: number, tag: string) => {
        const fg = colors[name];
        if (!fg) return;
        const r = contrast(fg.slice(0, 7), bg);
        if (r < min) out.push({ pair: `${name} on ${tag}`, where, ratio: r });
      };
      for (const name of TEXT) check(name, glass, 4.5, level);
      for (const name of UI) check(name, glass, 3, level);
      if (level === "pane" && colors["list-selected"]) {
        const row = band(glass, colors["list-selected"]);
        for (const name of ON_ROW) check(name, row, 4.5, "chosen row");
      }
    }
  }
  return out;
}

/** The glass for a theme: the designed strength, raised only as far as the theme needs. */
export function glassFor(p: Palette, scheme: Scheme): Glass {
  const d = GLASS_DEFAULT[scheme];
  const lightA = over(p.bg, p.action.slice(0, 7), d.lightA);
  const lightB = over(p.bg, p.focus.slice(0, 7), d.lightB);
  for (let a = d.a; a < 1; a = round2(a + 0.02)) {
    const g = { a, a2: Math.max(d.a2, a), lightA, lightB };
    if (glassRegressions(p, g).length === 0) return g;
  }
  return { a: 1, a2: 1, lightA, lightB };
}

/** The CSS custom properties (without the leading --) that paint a theme's glass. */
export function glassVars(g: Glass): Record<"glass-a" | "glass-a2" | "light-a" | "light-b", string> {
  return { "glass-a": String(g.a), "glass-a2": String(g.a2), "light-a": g.lightA, "light-b": g.lightB };
}
