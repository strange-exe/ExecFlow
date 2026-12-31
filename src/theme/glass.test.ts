import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BUILT_IN, themePalette } from "./themes";
import { OWN, type OwnPalette, type Scheme } from "./palettes";
import { GLASS_DEFAULT, glassFailures, glassFor, glassRegressions, glassVars } from "./glass";

/** Every built-in theme in every scheme it can paint ("match device" paints both). */
function everyTheme() {
  const out: { label: string; palette: ReturnType<typeof themePalette>["palette"]; scheme: Scheme }[] = [];
  for (const t of BUILT_IN) {
    for (const scheme of t.system ? (["light", "dark"] as const) : [t.scheme]) {
      out.push({ label: `${t.name} (${scheme})`, palette: themePalette(t, scheme).palette, scheme });
    }
  }
  return out;
}

describe("glassFor: the Lightbox's glass, per theme", () => {
  it("keeps Electric Blue, the default, at the designed strength in both schemes", () => {
    for (const scheme of ["light", "dark"] as const) {
      const g = glassFor(OWN["electric-blue"][scheme], scheme);
      expect(g.a, scheme).toBe(GLASS_DEFAULT[scheme].a);
      expect(g.a2, scheme).toBe(GLASS_DEFAULT[scheme].a2);
      expect(glassFailures(OWN["electric-blue"][scheme], g), scheme).toEqual([]);
    }
  });

  it("never makes a pair fail that passes on the theme's solid surface, in any theme", () => {
    const solidOnly: string[] = [];
    for (const { label, palette, scheme } of everyTheme()) {
      const g = glassFor(palette, scheme);
      expect(g.a, label).toBeGreaterThanOrEqual(GLASS_DEFAULT[scheme].a);
      expect(g.a, label).toBeLessThanOrEqual(1);
      expect(g.a2, label).toBeGreaterThanOrEqual(g.a);
      expect(glassRegressions(palette, g), label).toEqual([]);
      // Solid panels are the theme's own surface: exactly what it had before the redesign.
      if (g.a === 1) {
        expect(glassFailures(palette, g), label).toEqual(glassFailures(palette, { ...g, lightA: palette.bg, lightB: palette.bg }));
        solidOnly.push(label);
      }
    }
    // Most themes keep real glass: the fallback is the exception, not the rule.
    expect(solidOnly.length).toBeLessThan(everyTheme().length / 4);
  });

  it("raises the glass only as far as a theme needs (the first strength that passes)", () => {
    for (const { label, palette, scheme } of everyTheme()) {
      const g = glassFor(palette, scheme);
      if (g.a === GLASS_DEFAULT[scheme].a || g.a === 1) continue;
      const weaker = { ...g, a: Math.round((g.a - 0.02) * 100) / 100, a2: Math.max(GLASS_DEFAULT[scheme].a2, Math.round((g.a - 0.02) * 100) / 100) };
      expect(glassRegressions(palette, weaker).length, label).toBeGreaterThan(0);
    }
  });

  it("gives CSS-safe values: #rrggbb lights and strengths with at most two decimals", () => {
    for (const { label, palette, scheme } of everyTheme()) {
      const vars = glassVars(glassFor(palette, scheme));
      expect(Object.keys(vars).sort(), label).toEqual(["glass-a", "glass-a2", "light-a", "light-b"]);
      expect(vars["light-a"], label).toMatch(/^#[0-9a-f]{6}$/);
      expect(vars["light-b"], label).toMatch(/^#[0-9a-f]{6}$/);
      expect(vars["glass-a"], label).toMatch(/^(0\.\d{1,2}|1)$/);
      expect(vars["glass-a2"], label).toMatch(/^(0\.\d{1,2}|1)$/);
    }
  });
});

describe("tokens.css carries the own palettes' glass (no script needed to paint it)", () => {
  const css = readFileSync("src/styles/tokens.css", "utf8");
  // The selector each own palette's colours use in tokens.css (Deep Field is :root itself).
  const selector: Record<OwnPalette, Record<Scheme, string>> = {
    "deep-field": { light: ":root {", dark: ':root[data-theme="dark"] {' },
    "electric-blue": { light: ':root[data-palette="electric-blue"] {', dark: ':root[data-palette="electric-blue"][data-theme="dark"] {' },
    signal: { light: ':root[data-palette="signal"] {', dark: ':root[data-palette="signal"][data-theme="dark"] {' },
    slate: { light: ':root[data-palette="slate"] {', dark: ':root[data-palette="slate"][data-theme="dark"] {' },
  };
  for (const own of Object.keys(selector) as OwnPalette[]) {
    for (const scheme of ["light", "dark"] as const) {
      it(`${own} ${scheme}`, () => {
        const start = css.indexOf(selector[own][scheme]);
        expect(start, selector[own][scheme]).toBeGreaterThanOrEqual(0);
        const block = css.slice(start, css.indexOf("}", start));
        const want = glassVars(glassFor(OWN[own][scheme], scheme));
        for (const [name, value] of Object.entries(want)) expect(block, `--${name}`).toContain(`--${name}: ${value};`);
      });
    }
  }
});
