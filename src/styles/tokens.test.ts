/// <reference types="node" />
// The stylesheets against the token contract. CSS ignores an undefined var() silently (the
// declaration just falls back to its initial value), so a missed rename such as a leftover
// var(--accent) would pass every other test and quietly paint nothing; and nothing else stops a raw
// colour from slipping into a component rule. These two checks do.
import { readdirSync, readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { LINT_SPEC } from "../editor/extensions";
import { CHROME_SPEC } from "../editor/highlight";
import { COLOR_VARS, UI_MIXES } from "../theme/contrast";

const DIR = "src/styles";
const sheets = readdirSync(DIR).filter((f) => f.endsWith(".css")).map((f) => ({ file: f, text: readFileSync(`${DIR}/${f}`, "utf8") }));
const tokens = sheets.find((s) => s.file === "tokens.css")!.text;
/**
 * The About page's own palette (redesign 9, Living Graph): a token file like tokens.css, for that
 * page only, so the app's stylesheet carries none of it. Its names all start with --lg-; its pairs
 * are checked for contrast in about-tokens.test.ts.
 */
const TOKEN_FILES = ["tokens.css", "about-tokens.css"];
const aboutTokens = sheets.find((s) => s.file === "about-tokens.css")!.text;

/** Custom properties tokens.css declares (colours, mixes, fonts, sizes, space, shape, heights, motion), and the About page's --lg-* ones. */
const DECLARED = new Set([
  ...[...tokens.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]),
  ...[...aboutTokens.matchAll(/^\s*(--lg-[a-z0-9-]+)\s*:/gm)].map((m) => m[1]),
]);
/** Set at run time by the app's own code, or locally on one rule (with where). */
const RUNTIME = new Set([
  "--sidebar-w", // src/ui/layout.ts, the file list's width
  "--editor-rows", // src/ui/layout.ts, the editor's share of the centre column
  "--panel-rows", // src/ui/layout.ts, the panel's share
  "--chart-w", // src/ui/layout.ts, the chart board's width (1100 px and wider)
  "--console-w", // src/ui/layout.ts, the output's width beside the code
  "--level", // src/ui/tree.ts, a tree row's depth
  "--tail", // src/ui/tree.ts, a conflict copy name's uncut end, in ch
  "--row-h", // app.css, declared on .tree-row
  "--bs", // app.css, a file badge's height, declared on .file-badge
  "--kind", // about.css, a What's new change tag's hue, declared on each kind's rule
  "--fc-i", // src/flowchart/render.ts, a traced connector's place in the run trace's draw-in
  "--fc-chip-k", // src/ui/flowchart-view.ts, the chips' scale against the chart's zoom
  "--code-foot-cover", // app.css, declared on .editor-host below 900 px: the room Run takes over the code's foot
  "--vv-h", // src/ui/layout.ts, the height above the on-screen keyboard (phones)
  "--hang", // src/editor/hanging-indent.ts, a wrapped line's hanging indent (phones)
]);
/** The theme picker's preview tiles set their own colours as --tile-* on each tile. */
const RUNTIME_PREFIX = "--tile-";

const allowed = (name: string) =>
  (COLOR_VARS as readonly string[]).includes(name.slice(2)) ||
  name.slice(2) in UI_MIXES ||
  DECLARED.has(name) ||
  RUNTIME.has(name) ||
  name.startsWith(RUNTIME_PREFIX);

/** Every var(--x) in `text` that names nothing the contract or the app defines. */
function undefinedVars(text: string): string[] {
  return [...new Set([...text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)].map((m) => m[1]))].filter((name) => !allowed(name));
}

// Colour-bearing properties, and what their values may contain besides var(--token): lengths,
// numbers, line styles and the keywords that name no colour. color-mix() of tokens is allowed, and
// so are gradients of tokens (the What's new current-release border and ground): their function
// names and "from"/"to" name no colour, and a literal inside one still fails LITERAL below.
const COLOUR_PROPERTY = /^(color|background(-color)?|border(-(top|right|bottom|left|block|inline)(-(start|end))?)?(-color)?|outline(-color)?|box-shadow|text-shadow|fill|stroke|accent-color|caret-color|text-decoration(-color)?|column-rule(-color)?|scrollbar-color)$/;
const NOT_A_COLOUR = /var\(\s*--[a-z0-9-]+(\s*,\s*[^()]*)?\)|color-mix\(in srgb,|(repeating-)?(linear|radial|conic)-gradient\(|-?\d*\.?\d+(px|em|rem|%|ch|deg)?|\b(solid|dashed|dotted|double|none|transparent|currentColor|inherit|initial|unset|inset|underline|wavy|from|to)\b|[\s,()]/gi;
const LITERAL = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;

/** Declarations outside tokens.css that carry a raw colour. */
function rawColours(text: string): string[] {
  const out: string[] = [];
  const body = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of body.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    const [, prop, value] = m;
    if (prop.startsWith("--")) continue;
    if (LITERAL.test(value.replace(/color-mix\(in srgb,/g, ""))) out.push(`${prop}: ${value.trim()}`);
    else if (COLOUR_PROPERTY.test(prop) && value.replace(NOT_A_COLOUR, "") !== "") out.push(`${prop}: ${value.trim()}`);
  }
  return out;
}

describe("every var() names a real token", () => {
  it.each(sheets.map((s) => [s.file, s.text] as const))("%s", (_, text) => {
    expect(undefinedVars(text)).toEqual([]);
  });

  it("the editor's chrome and lint specs (CHROME_SPEC, LINT_SPEC)", () => {
    expect(undefinedVars(JSON.stringify(CHROME_SPEC))).toEqual([]);
    expect(undefinedVars(JSON.stringify(LINT_SPEC))).toEqual([]);
  });

  it("the check can fail: a v1 name, a typo and an undeclared size are caught", () => {
    expect(undefinedVars(".btn.primary { background: var(--accent); color: var(--on-accent); }")).toEqual(["--accent", "--on-accent"]);
    expect(undefinedVars(".x { color: var(--txet); font-size: var(--text-xs); border-radius: var(--r-panel); }")).toEqual(["--txet", "--text-xs", "--r-panel"]);
    expect(undefinedVars(".x { color: var(--text); width: var(--sidebar-w, 248px); background: var(--tile-bg); }")).toEqual([]);
  });

  it("every run-time name on the list is really set by the app", () => {
    const app = readFileSync(`${DIR}/app.css`, "utf8") + readFileSync(`${DIR}/about.css`, "utf8") + readFileSync("src/ui/layout.ts", "utf8") + readFileSync("src/ui/tree.ts", "utf8") + readFileSync("src/flowchart/render.ts", "utf8") + readFileSync("src/ui/flowchart-view.ts", "utf8") + readFileSync("src/editor/hanging-indent.ts", "utf8");
    for (const name of RUNTIME) expect(app, name).toMatch(new RegExp(`["\`\\s{;]${name}[:"]|${name}: `));
  });
});

describe("type, shape and desktop heights (redesign 2, option a)", () => {
  const body = tokens.replace(/\/\*[\s\S]*?\*\//g, "");
  /** The declarations of the first block that starts with `head`, as name to value. */
  const block = (head: string) => {
    const start = body.indexOf(head);
    expect(start, head).toBeGreaterThanOrEqual(0);
    const text = body.slice(start + head.length, body.indexOf("}", start));
    return Object.fromEntries([...text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  };
  const root = Object.assign({}, ...[...body.matchAll(/(?:^|\n):root \{([^}]*)\}/g)].map((m) => Object.fromEntries([...m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()]))));

  it("TASA Orbiter for the interface, Geist Mono for code, the log and file names, in every theme (Workbench, 2026-11-18)", () => {
    expect(root["--font-ui"]).toMatch(/^"TASA Orbiter", /);
    expect(root["--font-code"]).toMatch(/^"Geist Mono", /);
    expect(root["--font-name"]).toBe("var(--font-code)");
    // "Joined symbols" switches ligatures only, never the font.
    expect(body).not.toMatch(/data-ligatures="on"\][^{]*\{[^}]*--font-code/);
    expect(body).not.toMatch(/Source Sans 3|Source Code Pro|JetBrains Mono|"Geist"/);
  });

  it("self-hosts both as variable files: TASA Orbiter upright, Geist Mono upright and its real italic (for comments)", () => {
    const faces = [...tokens.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => m[1]);
    const face = (family: string, style: string) => faces.filter((f) => f.includes(`font-family: "${family}";`) && f.includes(`font-style: ${style};`));
    expect(faces).toHaveLength(3);
    expect(face("TASA Orbiter", "normal")[0]).toContain('src: url("@fontsource-variable/tasa-orbiter/files/tasa-orbiter-latin-wght-normal.woff2")');
    // Vercel's own Geist Mono 1.8.2 cut to Latin (scripts/subset-geist-mono.py): Fontsource's has no
    // coding ligatures, so "Joined symbols" did nothing in 0.36.0.
    expect(face("Geist Mono", "normal")[0]).toContain('src: url("./fonts/geist-mono-1.8.2-latin-wght-normal.woff2")');
    expect(face("Geist Mono", "italic")[0]).toContain('src: url("./fonts/geist-mono-1.8.2-latin-wght-italic.woff2")');
    for (const f of faces) expect(f).toContain("font-display: swap;");
  });

  it('"Joined symbols" turns on Geist Mono\'s Stylistic Set 11 (its coding ligatures), and only when chosen', () => {
    expect(body).toMatch(/:root\[data-ligatures="on"\] \*,\s*:root\[data-ligatures="on"\] \*::before,\s*:root\[data-ligatures="on"\] \*::after \{ font-feature-settings: "ss11"; \}/);
    expect(body.match(/ss11/g)).toHaveLength(1); // only in that rule, never unconditional
  });

  it("both Geist Mono files really carry Stylistic Set 11, labelled Coding ligatures", () => {
    // WOFF2 (w3.org/TR/WOFF2): a 48-byte header, a table directory, then every table in one Brotli
    // stream. GSUB and name are stored untransformed, so the feature tag and its UI label (UTF-16BE
    // in the name table) appear as bytes once the stream is unpacked.
    const tables = (bytes: Buffer): Buffer => {
      const numTables = bytes.readUInt16BE(12);
      const compressed = bytes.readUInt32BE(20);
      let at = 48;
      const base128 = () => {
        let value = 0;
        for (let i = 0; i < 5; i++) {
          const b = bytes[at++];
          value = value * 128 + (b & 0x7f);
          if (!(b & 0x80)) return value;
        }
        throw new Error("bad UIntBase128");
      };
      for (let t = 0; t < numTables; t++) {
        const flags = bytes[at++];
        let tag = (flags & 0x3f) === 10 ? "glyf" : (flags & 0x3f) === 11 ? "loca" : "";
        if ((flags & 0x3f) === 0x3f) { tag = bytes.subarray(at, at + 4).toString("latin1"); at += 4; }
        base128(); // origLength
        const version = flags >> 6;
        if (tag === "glyf" || tag === "loca" ? version === 0 : version !== 0) base128(); // transformLength
      }
      return brotliDecompressSync(bytes.subarray(at, at + compressed));
    };
    for (const style of ["normal", "italic"]) {
      const bytes = readFileSync(new URL(`./fonts/geist-mono-1.8.2-latin-wght-${style}.woff2`, import.meta.url));
      expect(bytes.subarray(0, 4).toString("latin1"), style).toBe("wOF2");
      expect(bytes.length, `${style}: Latin only`).toBeLessThan(45_000);
      const data = tables(bytes);
      expect(data.includes(Buffer.from("ss11", "latin1")), `${style}: ss11`).toBe(true);
      expect(data.includes(Buffer.from("Coding ligatures", "utf16le").swap16()), `${style}: label`).toBe(true);
    }
  });

  it("the type scale and shapes", () => {
    expect(root).toMatchObject({
      "--fs-hint": "12px", "--lh-hint": "16px", "--fs-2": "13px", "--lh-2": "18px", "--fs-1": "14px", "--lh-1": "20px", "--lh-prose": "22px",
      "--fs-section": "16px", "--lh-section": "22px", "--fs-title": "20px", "--lh-title": "26px", "--fs-display": "30px", "--lh-display": "36px",
      "--tracking-title": "-0.02em", "--r-key": "5px", "--r-control": "8px", "--r-dialog": "14px",
    });
  });

  it("roomier bars on desktop only (a fine pointer, 900 px and wider); touch and phones keep their 44 px targets", () => {
    expect(block("@media (min-width: 900px) and (pointer: fine) {\n  :root {")).toEqual({
      // Workbench Pro (S2): a 56 px top bar, the console's 44 px head, 32 px rows (the tree's, menus').
      "--h-topbar": "56px", "--h-head": "44px", "--h-panel-bar": "44px", "--h-row": "32px", "--h-status": "28px", "--tool": "30px", "--primary-h": "32px",
    });
    expect(block("@media (pointer: coarse), (max-width: 899px) {\n  :root {")).toMatchObject({ "--h-row": "44px", "--tool": "44px", "--primary-h": "44px" });
    // The rail (900 px and wider). The phone's bottom view bar left with the dock (0.29.0), and its height token with it.
    expect(root["--rail-w"]).toBe("64px");
    expect(root["--h-viewbar"]).toBeUndefined();
  });
});

describe("components hold no raw colour (only tokens.css, about-tokens.css and palettes.ts do)", () => {
  it.each(sheets.filter((s) => !TOKEN_FILES.includes(s.file)).map((s) => [s.file, s.text] as const))("%s", (_, text) => {
    expect(rawColours(text)).toEqual([]);
  });

  it("the About token file declares only --lg-* names, so it can never override an app token", () => {
    const names = [...aboutTokens.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|[;{])\s*(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((n) => !n.startsWith("--lg-"))).toEqual([]);
  });

  it("the checks read the real stylesheet: one changed declaration in app.css is caught", () => {
    const app = sheets.find((s) => s.file === "app.css")!.text;
    expect(app).toContain("  background: var(--bg);\n");
    expect(rawColours(app.replace("  background: var(--bg);\n", "  background: #fdfdff;\n"))).toEqual(["background: #fdfdff"]);
    expect(rawColours(app.replace("  background: var(--bg);\n", "  background: white;\n"))).toEqual(["background: white"]);
    expect(undefinedVars(app.replace("  background: var(--bg);\n", "  background: var(--accent);\n"))).toEqual(["--accent"]);
  });

  it("the check can fail: hex, rgb(), hsl(), oklch() and named colours are caught", () => {
    expect(rawColours(".a { color: #fff; } .b { background: rgb(0 0 0 / 0.5); } .c { border: 1px solid hsl(0 0% 50%); }")).toHaveLength(3);
    expect(rawColours(".d { outline: 2px solid red; } .e { box-shadow: 0 0 4px oklch(0.5 0.1 20); } .f { fill: rebeccapurple; }")).toHaveLength(3);
    expect(rawColours(".g { color: var(--text); border: 1px solid var(--border); background: transparent; border-color: color-mix(in srgb, var(--on-action) 55%, transparent); }")).toEqual([]);
  });
});

describe("the editor's Lightbox (lightbox.css, 2026-12-31)", () => {
  const lightbox = sheets.find((s) => s.file === "lightbox.css")!.text.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokenBody = tokens.replace(/\/\*[\s\S]*?\*\//g, "");

  it("sets Archivo for the editor's interface, self-hosted, and leaves tokens.css (the guides and legal pages) on TASA Orbiter", () => {
    expect(lightbox).toMatch(/:root \{\s*--font-ui: "Archivo", /);
    expect(lightbox).toContain('src: url("@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2")');
    expect(tokenBody).toMatch(/--font-brand: "TASA Orbiter", /);
  });

  it("goes solid without backdrop-filter and when reduced transparency is asked for", () => {
    expect(tokenBody).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{\s*:root \{ --glass-a: 1 !important; --glass-a2: 1 !important; \}/);
    expect(tokenBody).toMatch(/@media \(prefers-reduced-transparency: reduce\) \{\s*:root \{ --glass-a: 1 !important; --glass-a2: 1 !important; --glass-blur-2: none; \}/);
  });

  it("animates nothing, and blurs only the phone's drawer (nothing else has anything behind it but the lights)", () => {
    expect(lightbox).not.toMatch(/\b(transition|animation)\s*:/);
    const blurs = [...lightbox.matchAll(/([^{}]+)\{[^}]*(?<!-webkit-)backdrop-filter: var\(--glass-blur-2\)/g)].map((m) => m[1].trim());
    expect(blurs).toEqual([".workbench .sidebar"]);
    expect(lightbox.match(/(?<!-webkit-)backdrop-filter:/g)).toHaveLength(1);
  });
});
