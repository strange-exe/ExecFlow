/// <reference types="node" />
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPalette, COLOR_VARS, oklch } from "./contrast";
import { BASE_TOKENS, DEEP_FIELD, ELECTRIC_BLUE, POCKET_THEMES, SIGNAL, SLATE } from "./palettes";
import {
  applyTheme, BUILT_IN, CHOSEN_KEY, chooseTheme, chosenTheme, DEFAULT_SEEN_KEY, DEFAULT_THEME_ID, GLASS_VARS, PAINT_KEY, paintFor, parseThemeFile, SIGNAL_SYSTEM_ID, SLATE_SYSTEM_ID, themePalette, themeTemplate,
  type Theme,
} from "./themes";
import { glassFor, glassVars } from "./glass";

const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const pocketFile = () => ({ name: "Forest", scheme: "dark", colors: { ...POCKET_THEMES.find((t) => t.id === "nord")!.base } });
const byId = (id: string) => BUILT_IN.find((t) => t.id === id)!;

/** A localStorage stand-in. */
function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}

/** Just enough of a document for applyTheme() and theme-boot.js: <html> and the two theme-color metas. */
function fakeDocument() {
  const props = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const metas = ["(prefers-color-scheme: light)", "(prefers-color-scheme: dark)"].map((media) => {
    const attrs: Record<string, string> = { media, content: "" };
    return {
      media,
      get content() { return attrs.content; },
      set content(v: string) { attrs.content = v; },
      getAttribute: (k: string) => attrs[k] ?? null,
      setAttribute: (k: string, v: string) => void (attrs[k] = v),
    };
  });
  const documentElement = { dataset, style: { setProperty: (k: string, v: string) => void props.set(k, v), removeProperty: (k: string) => void props.delete(k) } };
  // addEventListener: theme-boot.js also watches for a start that fails (e2e/start-failed.spec.ts).
  return { document: { documentElement, querySelectorAll: () => metas, addEventListener: () => {} }, props, dataset, metas };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("built-in themes", () => {
  it("defaults to ExecFlow Electric Blue following the device, painted by tokens.css", () => {
    const def = byId(DEFAULT_THEME_ID);
    expect(def.id).toBe("electric-blue");
    expect(def.name).toBe("ExecFlow Electric Blue (match device)");
    expect(def.system).toBe(true);
    expect(def.own).toBe("electric-blue");
    expect(def.base).toBeUndefined();
    expect(paintFor(def)).toMatchObject({ palette: "electric-blue", colors: null }); // no inline colours
    expect(themePalette(def, "light").palette).toEqual(ELECTRIC_BLUE.light);
    expect(themePalette(def, "dark").palette).toEqual(ELECTRIC_BLUE.dark);
    for (const [id, name, scheme] of [["electric-blue-light", "ExecFlow Electric Blue Light", "light"], ["electric-blue-dark", "ExecFlow Electric Blue Dark", "dark"]] as const) {
      expect(byId(id), id).toMatchObject({ name, scheme, own: "electric-blue", group: "codeeditor" });
      expect(byId(id).system, id).toBeFalsy();
      expect(themePalette(byId(id)).palette, id).toEqual(ELECTRIC_BLUE[scheme]);
    }
  });

  it("keeps ExecFlow Signal (the default from 2026-10-25 to 2026-11-18) as a picker theme with its ids unchanged", () => {
    expect(SIGNAL_SYSTEM_ID).toBe("signal");
    for (const [id, name, system] of [["signal", "ExecFlow Signal (match device)", true], ["signal-light", "ExecFlow Signal Light", false], ["signal-dark", "ExecFlow Signal Dark", false]] as const) {
      const t = byId(id);
      expect(t, id).toMatchObject({ name, own: "signal", group: "codeeditor" });
      expect(Boolean(t.system), id).toBe(system);
      expect(paintFor(t)).toMatchObject({ palette: "signal", colors: null });
    }
    expect(themePalette(byId("signal"), "light").palette).toEqual(SIGNAL.light);
    expect(themePalette(byId("signal-dark")).palette).toEqual(SIGNAL.dark);
  });

  it("keeps ExecFlow Deep Field as a picker theme with its ids unchanged", () => {
    for (const [id, name, system] of [["deep-field", "ExecFlow Deep Field (match device)", true], ["deep-field-light", "ExecFlow Deep Field Light", false], ["deep-field-dark", "ExecFlow Deep Field Dark", false]] as const) {
      const t = byId(id);
      expect(t, id).toMatchObject({ name, own: "deep-field", group: "codeeditor" });
      expect(Boolean(t.system), id).toBe(system);
      expect(paintFor(t)).toMatchObject({ palette: "deep-field", colors: null });
    }
    expect(themePalette(byId("deep-field"), "dark").palette).toEqual(DEEP_FIELD.dark);
  });

  it("keeps ExecFlow Slate as a picker theme with its ids unchanged", () => {
    expect(SLATE_SYSTEM_ID).toBe("system");
    for (const [id, name, system] of [["system", "ExecFlow Slate (match device)", true], ["slate-light", "ExecFlow Slate Light", false], ["slate-dark", "ExecFlow Slate Dark", false]] as const) {
      const t = byId(id);
      expect(t, id).toMatchObject({ name, own: "slate", group: "codeeditor" });
      expect(Boolean(t.system), id).toBe(system);
      expect(paintFor(t)).toMatchObject({ palette: "slate", colors: null });
    }
    expect(themePalette(byId("slate-dark")).palette).toEqual(SLATE.dark);
  });

  it("lists ExecFlow's group in order: Electric Blue x3, Signal x3, Deep Field x3, Slate x3, High contrast", () => {
    expect(BUILT_IN.filter((t) => t.group === "codeeditor").map((t) => t.id)).toEqual([
      "electric-blue", "electric-blue-light", "electric-blue-dark", "signal", "signal-light", "signal-dark", "deep-field", "deep-field-light", "deep-field-dark", "system", "slate-light", "slate-dark", "high-contrast",
    ]);
  });

  it("offers Pocket Run's palettes, each with a unique id", () => {
    const ids = BUILT_IN.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["tokyo-night", "dracula", "one-dark-pro", "github-dark", "catppuccin-mocha", "rose-pine", "nord", "gruvbox-dark", "kanagawa", "everforest-dark", "ayu-dark", "night-owl", "solarized-light"]) {
      expect(ids, id).toContain(id);
    }
  });

  it("offers the themes added after Pocket Run's, each in its scheme and next to its family", () => {
    const added = {
      "tokyo-night-storm": "dark", "catppuccin-macchiato": "dark", "catppuccin-frappe": "dark", "rose-pine-moon": "dark",
      "kanagawa-dragon": "dark", "kanagawa-lotus": "light", "everforest-light": "light", "ayu-light": "light", vesper: "dark",
      poimandres: "dark", "vitesse-dark": "dark", "vitesse-light": "light", "flexoki-dark": "dark", "flexoki-light": "light", nightfox: "dark",
      // Owner, 2026-11-08 ("we are missing ... Horizon, Material"): material.vim's five and Horizon's two.
      material: "dark", "material-palenight": "dark", "material-ocean": "dark", "material-darker": "dark", "material-lighter": "light",
      horizon: "dark", "horizon-bright": "light",
      // 2026-12-18 (found with scripts/find-themes.mjs; owner's brief: new popular themes): MIT repositories, palettes read at a pinned commit.
      "synthwave-84": "dark", cobalt2: "dark", "winter-is-coming-dark-blue": "dark", "winter-is-coming-dark-black": "dark", "winter-is-coming-light": "light",
      "aura-dark": "dark", "aura-soft-dark": "dark", andromeda: "dark",
      sonokai: "dark", "sonokai-atlantis": "dark", "sonokai-andromeda": "dark", "sonokai-shusia": "dark", "sonokai-maia": "dark", "sonokai-espresso": "dark",
    } as const;
    for (const [id, scheme] of Object.entries(added)) expect(byId(id), id).toMatchObject({ scheme });
    // Pocket Run's 21 (High contrast among them) and these 36; the README's theme table names the same 57.
    expect(POCKET_THEMES).toHaveLength(57);
    const order = POCKET_THEMES.map((t) => t.id);
    for (const [family, member] of [["tokyo-night", "tokyo-night-storm"], ["catppuccin-mocha", "catppuccin-macchiato"], ["rose-pine", "rose-pine-moon"], ["kanagawa", "kanagawa-dragon"], ["everforest-dark", "everforest-light"], ["ayu-mirage", "ayu-light"], ["material", "material-palenight"], ["material-darker", "material-lighter"], ["horizon", "horizon-bright"], ["winter-is-coming-dark-blue", "winter-is-coming-dark-black"], ["winter-is-coming-dark-black", "winter-is-coming-light"], ["aura-dark", "aura-soft-dark"], ["sonokai", "sonokai-atlantis"], ["sonokai-atlantis", "sonokai-andromeda"], ["sonokai-andromeda", "sonokai-shusia"], ["sonokai-shusia", "sonokai-maia"], ["sonokai-maia", "sonokai-espresso"]]) {
      expect(order.indexOf(member), member).toBe(order.indexOf(family) + 1);
      expect(byId(member).group, member).toBe(byId(family).group);
    }
  });

  it("a palette theme paints inline colours and its own scheme", () => {
    const tokyo = byId("tokyo-night");
    const paint = paintFor(tokyo);
    expect(paint.scheme).toBe("dark");
    expect(paint.palette).toBe("palette");
    expect(paint.colors?.bg).toBe("#1a1b26");
  });

  // The owner's "heavy solid blue band" (0.7.0): every theme's selection is translucent, so it reads
  // as a tint over the code ground, never as a solid fill; its strength stays a tint too (the
  // selected text keeps its contrast through the contrast contract, contrast.ts).
  it.each(BUILT_IN.flatMap((t) => (t.system ? (["light", "dark"] as const).map((s) => [t.id, s] as const) : [[t.id, t.scheme] as const])))(
    "%s (%s): the selection is a translucent tint",
    (id, scheme) => {
      const { selection } = themePalette(byId(id), scheme).palette;
      expect(selection, "#rrggbbaa").toMatch(/^#[0-9a-f]{8}$/);
      const a = parseInt(selection.slice(7), 16) / 255;
      expect(a).toBeGreaterThan(0.08);
      expect(a).toBeLessThanOrEqual(0.36);
    },
  );

  it("a device that saved Slate's 'match device' (an old default) stays on Slate; nothing saved gets Electric Blue", () => {
    vi.stubGlobal("localStorage", memoryStorage({ [CHOSEN_KEY]: "system" }));
    expect(chosenTheme()).toMatchObject({ id: "system", own: "slate", system: true });
    vi.stubGlobal("localStorage", memoryStorage());
    expect(chosenTheme()).toMatchObject({ id: "electric-blue", own: "electric-blue", system: true });
    vi.stubGlobal("localStorage", memoryStorage({ [CHOSEN_KEY]: "no-such-theme" }));
    expect(chosenTheme().id).toBe("electric-blue");
  });
});

describe("moving the old defaults to Electric Blue (once)", () => {
  it.each([
    ["Signal's 'match device', marked by a Signal build", { [CHOSEN_KEY]: "signal", [DEFAULT_SEEN_KEY]: "signal" }],
    ["Signal's 'match device', unmarked", { [CHOSEN_KEY]: "signal" }],
    ["Deep Field's 'match device', unmarked (saved before Signal)", { [CHOSEN_KEY]: "deep-field" }],
  ])("%s moves to Electric Blue, and the move is saved", (_, initial) => {
    const storage = memoryStorage(initial);
    vi.stubGlobal("localStorage", storage);
    expect(chosenTheme().id).toBe("electric-blue");
    expect(storage.data.get(CHOSEN_KEY)).toBe("electric-blue");
    expect(storage.data.get(DEFAULT_SEEN_KEY)).toBe("electric-blue");
  });

  it("Deep Field's 'match device' chosen in a Signal build (marked) stays: it was a choice", () => {
    const storage = memoryStorage({ [CHOSEN_KEY]: "deep-field", [DEFAULT_SEEN_KEY]: "signal" });
    vi.stubGlobal("localStorage", storage);
    expect(chosenTheme().id).toBe("deep-field");
    expect(storage.data.get(CHOSEN_KEY)).toBe("deep-field");
  });

  it.each(["signal", "deep-field"])("happens once: %s's 'match device' chosen again afterwards stays", (id) => {
    const storage = memoryStorage({ [CHOSEN_KEY]: id });
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("document", fakeDocument().document);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(chosenTheme().id).toBe("electric-blue");
    chooseTheme(byId(id));
    expect(chosenTheme().id).toBe(id);
    expect(chosenTheme().id).toBe(id);
    expect(storage.data.get(CHOSEN_KEY)).toBe(id);
    expect(storage.data.get(DEFAULT_SEEN_KEY)).toBe("electric-blue");
  });

  it.each(["signal-light", "signal-dark", "deep-field-light", "deep-field-dark", "system", "slate-light", "dracula", "high-contrast", "electric-blue-dark"])("an explicit choice stays: %s", (id) => {
    for (const seen of [undefined, "signal", "electric-blue"]) {
      const storage = memoryStorage(seen ? { [CHOSEN_KEY]: id, [DEFAULT_SEEN_KEY]: seen } : { [CHOSEN_KEY]: id });
      vi.stubGlobal("localStorage", storage);
      expect(chosenTheme().id, `${id} ${seen}`).toBe(id);
      expect(storage.data.get(CHOSEN_KEY)).toBe(id);
    }
  });

  it("a device with nothing to move gets nothing written; Signal's 'match device' chosen there later is never moved", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("document", fakeDocument().document);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(chosenTheme().id).toBe("electric-blue");
    expect([...storage.data.keys()]).toEqual([]);
    chooseTheme(byId("signal"));
    expect(storage.data.get(DEFAULT_SEEN_KEY)).toBe("electric-blue");
    expect(chosenTheme().id).toBe("signal");
  });

  it("storage that throws: Electric Blue for this visit, nothing breaks", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => undefined });
    expect(chosenTheme().id).toBe("electric-blue");
  });
});

describe("applyTheme", () => {
  const paint = (theme: Theme, dark = false) => {
    const doc = fakeDocument();
    const storage = memoryStorage();
    vi.stubGlobal("document", doc.document);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: dark && q.includes("dark") }));
    doc.props.set("--bg", "#123456"); // left over from a palette theme
    doc.props.set("--glass-a", "0.9"); // and its glass
    applyTheme(theme);
    return { ...doc, stored: JSON.parse(storage.data.get(PAINT_KEY)!) };
  };

  it("Electric Blue (the default): data-palette=electric-blue, no inline colours, its toolbar colour per scheme", () => {
    const r = paint(byId("electric-blue"), true);
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "electric-blue", themeId: "electric-blue" });
    expect(r.props.size).toBe(0);
    expect(r.metas.map((m) => m.content)).toEqual([ELECTRIC_BLUE.light.surface, ELECTRIC_BLUE.dark.surface]);
    expect(r.stored).toEqual({ system: true, scheme: "dark", palette: "electric-blue", colors: null });
    const light = paint(byId("electric-blue-light"), true);
    expect(light.dataset).toMatchObject({ theme: "light", palette: "electric-blue" });
    expect(light.metas.map((m) => m.content)).toEqual([ELECTRIC_BLUE.light.surface, ELECTRIC_BLUE.light.surface]);
  });

  it("Signal: data-palette=signal, no inline colours, Signal's toolbar colour per scheme", () => {
    const r = paint(byId("signal"), true);
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "signal", themeId: "signal" });
    expect(r.props.size).toBe(0);
    expect(r.metas.map((m) => m.content)).toEqual([SIGNAL.light.surface, SIGNAL.dark.surface]);
    expect(r.stored).toEqual({ system: true, scheme: "dark", palette: "signal", colors: null });
    const light = paint(byId("signal-light"), true);
    expect(light.dataset).toMatchObject({ theme: "light", palette: "signal" });
    expect(light.metas.map((m) => m.content)).toEqual([SIGNAL.light.surface, SIGNAL.light.surface]);
  });

  it("Deep Field: no data-palette, no inline colours, the toolbar colour per scheme", () => {
    const r = paint(byId("deep-field"), true);
    expect(r.dataset.theme).toBe("dark");
    expect("palette" in r.dataset).toBe(false);
    expect(r.props.size).toBe(0);
    expect(r.metas.map((m) => m.content)).toEqual([DEEP_FIELD.light.surface, DEEP_FIELD.dark.surface]);
    expect(r.stored).toEqual({ system: true, scheme: "dark", palette: "deep-field", colors: null });
  });

  it("Slate: data-palette=slate, no inline colours, Slate's toolbar colour", () => {
    const r = paint(byId("slate-dark"));
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "slate" });
    expect(r.props.size).toBe(0);
    expect(r.metas.map((m) => m.content)).toEqual([SLATE.dark.surface, SLATE.dark.surface]);
  });

  it("a palette theme: data-palette=palette, all 40 colours and its 4 glass values inline", () => {
    const dracula = byId("dracula");
    const r = paint(dracula);
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "palette" });
    const glass = glassVars(glassFor(themePalette(dracula).palette, "dark"));
    expect([...r.props.keys()].sort()).toEqual([...COLOR_VARS, ...Object.keys(glass)].map((v) => `--${v}`).sort());
    for (const [name, value] of Object.entries(glass)) expect(r.props.get(`--${name}`), name).toBe(value);
    expect(r.stored.glass).toEqual(glass);
    expect(r.props.get("--bg")).toBe("#282a36");
    expect(r.metas.map((m) => m.content)).toEqual([themePalette(dracula).palette.surface, themePalette(dracula).palette.surface]);
  });
});

describe("public/theme-boot.js (runs before any module)", () => {
  const source = readFileSync("public/theme-boot.js", "utf8");
  const boot = (stored: Record<string, string>, dark: boolean) => {
    const doc = fakeDocument();
    runInNewContext(source, { document: doc.document, window: { addEventListener: () => {} }, localStorage: memoryStorage(stored), matchMedia: (q: string) => ({ matches: dark && q.includes("dark") }) });
    return doc;
  };
  const paintOf = (theme: Theme, scheme: "light" | "dark") => JSON.stringify({ ...paintFor(theme), scheme });

  it("nothing stored: Electric Blue following the device (data-palette=electric-blue), and its toolbar colours", () => {
    for (const dark of [false, true]) {
      const r = boot({}, dark);
      expect(r.dataset.theme).toBe(dark ? "dark" : "light");
      expect(r.dataset.palette).toBe("electric-blue");
      expect(r.props.size).toBe(0);
      expect(r.metas.map((m) => m.getAttribute("content"))).toEqual([ELECTRIC_BLUE.light.surface, ELECTRIC_BLUE.dark.surface]);
    }
  });

  it("an old default's paint (Signal or Deep Field, match device) is painted as Electric Blue until the move is marked, as the app decides (no flash)", () => {
    const signal = JSON.stringify({ system: true, scheme: "light", palette: "signal", colors: null });
    const deep = JSON.stringify({ system: true, scheme: "light", palette: "deep-field", colors: null });
    // The same storage cases as chosenTheme()'s move, read the same way.
    const oldDefaults: Record<string, string>[] = [{ [PAINT_KEY]: signal }, { [PAINT_KEY]: signal, [DEFAULT_SEEN_KEY]: "signal" }, { [PAINT_KEY]: deep }];
    for (const stored of oldDefaults) {
      const moved = boot(stored, true);
      expect(moved.dataset, JSON.stringify(stored)).toMatchObject({ theme: "dark", palette: "electric-blue" });
      expect(moved.metas.map((m) => m.getAttribute("content"))).toEqual([ELECTRIC_BLUE.light.surface, ELECTRIC_BLUE.dark.surface]);
    }
    // Once the device is marked, an old default's "match device" is a choice made since: painted as stored.
    const keptSignal = boot({ [PAINT_KEY]: signal, [DEFAULT_SEEN_KEY]: "electric-blue" }, true);
    expect(keptSignal.dataset).toMatchObject({ theme: "dark", palette: "signal" });
    expect(keptSignal.metas.map((m) => m.getAttribute("content"))).toEqual([SIGNAL.light.surface, SIGNAL.dark.surface]);
    for (const seen of ["signal", "electric-blue"]) {
      const kept = boot({ [PAINT_KEY]: deep, [DEFAULT_SEEN_KEY]: seen }, true);
      expect(kept.dataset.theme).toBe("dark");
      expect("palette" in kept.dataset, seen).toBe(false);
      expect(kept.metas.map((m) => m.getAttribute("content"))).toEqual([DEEP_FIELD.light.surface, DEEP_FIELD.dark.surface]);
    }
    // The fixed light and dark were explicit choices: never moved.
    const fixed = boot({ [PAINT_KEY]: paintOf(byId("deep-field-light"), "light") }, true);
    expect(fixed.dataset.theme).toBe("light");
    expect("palette" in fixed.dataset).toBe(false);
    expect(boot({ [PAINT_KEY]: paintOf(byId("signal-light"), "light") }, true).dataset).toMatchObject({ theme: "light", palette: "signal" });
  });

  it("paints exactly what chosenTheme() picks, for every stored case (the boot script and themes.ts agree)", () => {
    const cases: Record<string, string>[] = [
      {}, { [CHOSEN_KEY]: "signal" }, { [CHOSEN_KEY]: "signal", [DEFAULT_SEEN_KEY]: "signal" }, { [CHOSEN_KEY]: "signal", [DEFAULT_SEEN_KEY]: "electric-blue" },
      { [CHOSEN_KEY]: "deep-field" }, { [CHOSEN_KEY]: "deep-field", [DEFAULT_SEEN_KEY]: "signal" }, { [CHOSEN_KEY]: "deep-field", [DEFAULT_SEEN_KEY]: "electric-blue" },
      { [CHOSEN_KEY]: "signal-dark" }, { [CHOSEN_KEY]: "system" }, { [CHOSEN_KEY]: "electric-blue-light" },
    ];
    for (const initial of cases) {
      // What a build before this one stored: the chosen theme's paint, beside the same keys.
      const id = initial[CHOSEN_KEY];
      const stored = id ? { ...initial, [PAINT_KEY]: JSON.stringify(paintFor(byId(id))) } : initial;
      const booted = boot(stored, true);
      vi.stubGlobal("localStorage", memoryStorage(stored));
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("dark") }));
      const app = paintFor(chosenTheme());
      expect(booted.dataset.palette ?? "deep-field", JSON.stringify(initial)).toBe(app.palette);
      expect(booted.dataset.theme, JSON.stringify(initial)).toBe(app.scheme);
    }
  });

  it("the boot script's keys are the app's", () => {
    expect(source).toContain(`"${PAINT_KEY}"`);
    expect(source).toContain(`"${DEFAULT_SEEN_KEY}"`);
    expect(source).toContain(`"${DEFAULT_THEME_ID}"`);
  });

  it("a payload written before Deep Field (no palette field) paints Slate, its 'match device' included", () => {
    const r = boot({ "codeeditor:theme-paint": JSON.stringify({ system: true, scheme: "light", colors: null }) }, true);
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "slate" });
    expect(r.metas.map((m) => m.getAttribute("content"))).toEqual([SLATE.light.surface, SLATE.dark.surface]);
    const fixed = boot({ "codeeditor:theme-paint": JSON.stringify({ system: false, scheme: "dark", colors: null }) }, false);
    expect(fixed.dataset).toMatchObject({ theme: "dark", palette: "slate" });
  });

  it("repaints what applyTheme() stored: Electric Blue, Signal, Slate, Deep Field and a palette theme (band alpha only on bands)", () => {
    expect(boot({ "codeeditor:theme-paint": paintOf(byId("electric-blue-dark"), "dark") }, false).dataset).toMatchObject({ theme: "dark", palette: "electric-blue" });
    expect(boot({ "codeeditor:theme-paint": paintOf(byId("signal-dark"), "dark") }, false).dataset).toMatchObject({ theme: "dark", palette: "signal" });
    expect(boot({ "codeeditor:theme-paint": paintOf(byId("slate-light"), "light") }, true).dataset).toMatchObject({ theme: "light", palette: "slate" });
    const deep = boot({ "codeeditor:theme-paint": paintOf(byId("deep-field-dark"), "dark") }, false);
    expect(deep.dataset.theme).toBe("dark");
    expect("palette" in deep.dataset).toBe(false);
    const dracula = byId("dracula");
    const stored = JSON.parse(paintOf(dracula, "dark"));
    stored.colors.text = "#f8f8f2aa"; // alpha on a non-band token: refused
    stored.colors.bg = "url(x)"; // not a colour: refused
    const r = boot({ "codeeditor:theme-paint": JSON.stringify(stored) }, false);
    expect(r.dataset).toMatchObject({ theme: "dark", palette: "palette" });
    expect(r.props.get("--active-line")).toBe(themePalette(dracula).palette["active-line"]);
    expect(r.props.get("--active-line")).toHaveLength(9);
    expect(r.props.has("--text")).toBe(false);
    expect(r.props.has("--bg")).toBe(false);
    expect(r.props.size).toBe(COLOR_VARS.length - 2 + 4);
  });

  it("paints a palette theme's glass before any module, as the app computed it; a tampered value is refused", () => {
    const dracula = byId("dracula");
    const want = glassVars(glassFor(themePalette(dracula).palette, "dark"));
    const r = boot({ "codeeditor:theme-paint": paintOf(dracula, "dark") }, false);
    for (const [name, value] of Object.entries(want)) expect(r.props.get(`--${name}`), name).toBe(value);
    const stored = JSON.parse(paintOf(dracula, "dark"));
    stored.glass["glass-a"] = "1; background: url(x)";
    stored.glass["light-a"] = "red";
    stored.glass["glass-a2"] = "1.5";
    stored.glass["h-topbar"] = "0.5";
    const bad = boot({ "codeeditor:theme-paint": JSON.stringify(stored) }, false);
    for (const name of ["--glass-a", "--light-a", "--glass-a2", "--h-topbar"]) expect(bad.props.has(name), name).toBe(false);
    expect(bad.props.get("--light-b")).toBe(want["light-b"]);
    // An own palette's glass is in tokens.css: nothing inline.
    expect(boot({ "codeeditor:theme-paint": paintOf(byId("slate-dark"), "dark") }, false).props.size).toBe(0);
  });

  it("an unknown palette name, or a palette theme with nothing to paint, falls back to the default, Electric Blue", () => {
    const r = boot({ "codeeditor:theme-paint": JSON.stringify({ system: false, scheme: "light", palette: "evil", colors: null }) }, false);
    expect(r.dataset.palette).toBe("electric-blue");
    expect(r.dataset.theme).toBe("light");
    const empty = boot({ "codeeditor:theme-paint": JSON.stringify({ system: false, scheme: "dark", palette: "palette", colors: null }) }, false);
    expect(empty.dataset).toMatchObject({ theme: "dark", palette: "electric-blue" });
    expect(empty.props.size).toBe(0);
  });

  it("applies the 40 colour names (and the glass's four) only: a layout or size token given a colour (a tampered payload) is refused", () => {
    const stored = JSON.parse(paintOf(byId("dracula"), "dark"));
    stored.colors["h-topbar"] = "#000000";
    stored.colors["code-size"] = "#000000";
    stored.colors["fs-1"] = "#000000";
    const r = boot({ "codeeditor:theme-paint": JSON.stringify(stored) }, false);
    for (const name of ["--h-topbar", "--code-size", "--fs-1"]) expect(r.props.has(name), name).toBe(false);
    expect([...r.props.keys()].sort()).toEqual([...COLOR_VARS, ...GLASS_VARS].map((v) => `--${v}`).sort());
  });
});

describe("theme files", () => {
  it("loads a Pocket Run theme file unchanged, and the result is readable", () => {
    const parsed = parseThemeFile(json(pocketFile()));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.theme.id).toBe("custom:forest");
    expect(parsed.theme.custom).toBe(true);
    expect(checkPalette(themePalette(parsed.theme).palette).filter((r) => !r.pass)).toEqual([]);
  });

  it("accepts ExecFlow's extra syntax colours", () => {
    const file = pocketFile();
    const parsed = parseThemeFile(json({ ...file, colors: { ...file.colors, "syn-type": "#e5c07b" } }));
    expect(parsed.ok && themePalette(parsed.theme).palette["syn-type"]).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each([
    ["an unknown setting", { ...pocketFile(), css: "body{}" }, /Unknown setting/],
    ["a missing colour", { ...pocketFile(), colors: { paper: "#000000" } }, /Missing colours/],
    ["an unknown colour name", { ...pocketFile(), colors: { ...pocketFile().colors, background: "#000000" } }, /Unknown colour name/],
    ["a colour that isn't #rrggbb", { ...pocketFile(), colors: { ...pocketFile().colors, ink: "url(javascript:alert(1))" } }, /must be colours/],
    ["a translucent colour", { ...pocketFile(), colors: { ...pocketFile().colors, sheet: "#1e1e2e80" } }, /must be colours/],
    ["a bad scheme", { ...pocketFile(), scheme: "dim" }, /scheme/],
    ["no name", { ...pocketFile(), name: "  " }, /name/],
  ])("refuses %s", (_, data, error) => {
    const parsed = parseThemeFile(json(data));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toMatch(error);
  });

  it("refuses files that aren't JSON, are too big, or hide characters", () => {
    expect(parseThemeFile(new TextEncoder().encode("{nope")).ok).toBe(false);
    expect(parseThemeFile(new Uint8Array(17 * 1024).fill(32)).ok).toBe(false);
    const zeroWidth = String.fromCodePoint(0x200b);
    expect(parseThemeFile(json({ ...pocketFile(), name: `For${zeroWidth}est` })).ok).toBe(false);
  });

  it("a key whose JSON escape decodes to a direction character is named with it made visible", () => {
    // The file's bytes are plain ASCII (the six characters backslash-u-2-0-2-e), so checkBytes passes.
    const escape = `${String.fromCodePoint(0x5c)}u202e`;
    const rlo = String.fromCodePoint(0x202e);
    const text = JSON.stringify(pocketFile()).replace(/}$/, `,"${escape}evil":1}`);
    const colours = JSON.stringify({ ...pocketFile(), colors: { ...pocketFile().colors } }).replace(/"colors":\{/, `"colors":{"${escape}x":"#000000",`);
    for (const file of [text, colours]) {
      const parsed = parseThemeFile(new TextEncoder().encode(file));
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.error).not.toContain(rlo);
      expect(parsed.error).toContain("[U+202E]");
    }
  });

  it("strips anything but letters, digits and simple punctuation from the name", () => {
    const parsed = parseThemeFile(json({ ...pocketFile(), name: "<img src=x onerror=alert(1)> Mine" }));
    expect(parsed.ok && parsed.theme.name).not.toMatch(/[<>=]/);
  });

  it("the template round-trips: an own palette's colours come back from a file, moved only where the guard must", () => {
    // The file carries 21 colours; the token each one becomes.
    const FILE_TO_TOKEN = {
      paper: "surface", sheet: "bg", bar: "surface-raised", ink: "text", muted: "text-muted", rule: "border", accent: "action",
      "on-accent": "on-action", ok: "success", err: "danger", warn: "warning", "syn-keyword": "syn-keyword", "syn-string": "syn-string",
      "syn-number": "syn-number", "syn-comment": "syn-comment", "syn-def": "syn-function", "syn-type": "syn-type", "syn-variable": "syn-variable",
      "syn-operator": "syn-operator", "syn-macro": "syn-macro", "syn-punctuation": "syn-punctuation",
    } as const;
    for (const [label, palette, scheme] of [["Slate light", SLATE.light, "light"], ["Slate dark", SLATE.dark, "dark"], ["Deep Field light", DEEP_FIELD.light, "light"], ["Deep Field dark", DEEP_FIELD.dark, "dark"], ["Signal light", SIGNAL.light, "light"], ["Signal dark", SIGNAL.dark, "dark"], ["Electric Blue light", ELECTRIC_BLUE.light, "light"], ["Electric Blue dark", ELECTRIC_BLUE.dark, "dark"]] as const) {
      const text = themeTemplate(`My ${label}`, scheme, palette);
      const data = JSON.parse(text);
      expect(Object.keys(data.colors).sort(), label).toEqual(Object.keys(FILE_TO_TOKEN).sort());
      for (const k of BASE_TOKENS) expect(data.colors[k], `${label} ${k}`).toBe(palette[FILE_TO_TOKEN[k]]);
      const parsed = parseThemeFile(new TextEncoder().encode(text));
      expect(parsed.ok, label).toBe(true);
      if (!parsed.ok) continue;
      const { palette: back, adjusted } = themePalette(parsed.theme);
      expect(back, label).toMatchObject({ bg: palette.bg, surface: palette.surface, text: palette.text, action: palette.action, "on-action": palette["on-action"], danger: palette.danger });
      // The 16-colour format derives its own bands (an opaque 18% selection under a 14% error band),
      // darker in light mode than the own palettes' tuned ones, so the guard may lift syntax
      // colours there: by small steps, hue kept, and reported. Everything else comes back exactly.
      for (const token of Object.values(FILE_TO_TOKEN)) {
        if (!adjusted.includes(token)) {
          expect(back[token], `${label} ${token}`).toBe(palette[token]);
          continue;
        }
        expect(token, `${label}: only syntax colours move`).toMatch(/^syn-/);
        const [was, now] = [oklch(palette[token]), oklch(back[token])];
        expect(Math.abs(was.h - now.h), `${label} ${token} keeps its hue`).toBeLessThan(5);
        expect(was.L - now.L, `${label} ${token} moves a small step`).toBeLessThan(0.05);
      }
    }
    // Slate dark's colours all pass the derived bands: its file comes back exactly.
    const dark = parseThemeFile(new TextEncoder().encode(themeTemplate("My Slate", "dark", SLATE.dark)));
    expect(dark.ok && themePalette(dark.theme).adjusted).toEqual([]);
  });
});
