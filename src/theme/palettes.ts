// Colour palettes on token contract v2 (src/theme/contrast.ts COLOR_VARS). ExecFlow's own four
// palettes, Electric Blue (the default since 2026-11-18), Signal (the default from 2026-10-25),
// Deep Field (the default before it) and Slate, are painted by tokens.css before any script runs (a
// unit test keeps the two files equal); all four pass every pair as designed, so the guard never
// moves them.
//
// The other palettes are Pocket Run's editor themes (its src/themes.ts, same author, MIT), kept as
// their 16 base colours and expanded onto ExecFlow's variable contract
// by expandBase() below. Palette sources, as Pocket Run recorded them (fetched 2026-10-10/12):
//   Tokyo Night       github.com/folke/tokyonight.nvim extras (Apache-2.0)
//   Catppuccin        github.com/catppuccin/palette (MIT)
//   Dracula           draculatheme.com/spec (MIT)
//   GitHub-style      github.com/primer/github-vscode-theme v6.3.5 (MIT)
//   One Dark Pro      github.com/Binaryify/OneDark-Pro (MIT)
//   Rose Pine         github.com/rose-pine/rose-pine-palette and rose-pine/vscode (MIT)
//   Nord              github.com/nordtheme/nord and nordtheme/visual-studio-code (MIT)
//   Gruvbox           github.com/morhetz/gruvbox, gruvbox-community/gruvbox (MIT)
//   Kanagawa          github.com/rebelot/kanagawa.nvim (MIT)
//   Everforest        github.com/sainnhe/everforest (MIT)
//   Ayu               github.com/ayu-theme/vscode-ayu (MIT)
//   Night Owl         github.com/sdras/night-owl-vscode-theme (MIT)
//   Solarized         ethanschoonover.com/solarized, altercation/vim-colors-solarized (MIT)
// Added in ExecFlow, in the same 16-colour format and the same role mapping as their family's
// existing entry (fetched 2026-10-23 from each repository's own palette file; licence read in its
// LICENSE file):
//   Tokyo Night Storm         folke/tokyonight.nvim lua/tokyonight/colors/storm.lua (Apache-2.0)
//   Catppuccin Macchiato, Frappe  catppuccin/palette palette.json (MIT)
//   Rose Pine Moon            rose-pine/rose-pine-palette source/index.ts (MIT)
//   Kanagawa Dragon, Lotus    rebelot/kanagawa.nvim lua/kanagawa/colors.lua and themes.lua (MIT)
//   Everforest Light          sainnhe/everforest autoload/everforest.vim, "medium" (MIT)
//   Ayu Light                 ayu-theme/vscode-ayu ayu-light.json (MIT)
//   Vesper                    raunofreiberg/vesper themes/Vesper-dark-color-theme.json (MIT)
//   Poimandres                drcmda/poimandres-theme themes/poimandres-color-theme.json (MIT)
//   Vitesse Dark, Light       antfu/vscode-theme-vitesse scripts/colors.ts (MIT)
//   Flexoki Dark, Light       kepano/flexoki vscode/Flexoki-*-color-theme.json (MIT)
//   Nightfox                  EdenEast/nightfox.nvim lua/nightfox/palette/nightfox.lua (MIT)
// Added 2026-11-08 (owner: "we are missing ... Horizon, Material"):
//   Horizon, Horizon Bright   jolaleye/horizon-theme-vscode themes/horizon.json, horizon-bright.json
//                             (MIT; the repository is archived, its last release kept as is)
//   Material, Palenight, Ocean, Darker, Lighter  kaicataldo/material.vim colors/material.vim (MIT), the
//                             open palette of the Material Theme (Equinusocio's VS Code theme is now closed
//                             source); keyword purple, string green, number orange, function blue, type
//                             yellow, operator cyan, as that file assigns them. Its five variants have no
//                             sidebar colour, so the page behind the code is the variant's line_highlight
//                             and the header strips its selection.
// Horizon's comments are translucent: #bbbbbb4d on #1c1e26 is #4c4d53 and #33333380 on #fdf0ed is
// #989190; each also serves as the theme's secondary text, which has no colour of its own there.
// Horizon's Run is its badge pink (#e95378, #e84a72) with dark text.
// Added 2026-12-18 (found with scripts/find-themes.mjs, whose report listed the widely used ones; each
// repository's own LICENSE read as MIT at the commit named, each palette read as text from the file
// named at that same commit, nothing downloaded or run):
//   SynthWave '84     robb0wen/synthwave-vscode ecfa2fe1 themes/synthwave-color-theme.json
//   Cobalt2           wesbos/cobalt2-vscode c4e95743 theme/cobalt2.json
//   Winter is Coming (Dark Blue, Dark Black, Light)  johnpapa/vscode-winteriscoming 26054783 (v1.5.0)
//                     themes/WinterIsComing-dark-blue-, dark-, light-color-theme.json
//   Aura Dark, Soft Dark  daltonmenezes/aura-theme 20924aa0 packages/vscode/themes/aura-dark-, aura-soft-dark-color-theme.json
//   Andromeda         EliverLara/Andromeda d1abb48c (v1.10.0) themes/Andromeda-color-theme.json
//   Sonokai (Default, Atlantis, Andromeda, Shusia, Maia, Espresso)  sainnhe/sonokai 87b181cd
//                     autoload/sonokai.vim (the six palettes) and colors/sonokai.vim (which colour each group takes)
// The VS Code themes take their colours from the theme JSON like this: paper the side bar, sheet the
// editor, bar a raised widget or input ground, ink the editor text, rule a border, Run the button (badge
// where the theme has no button colour), ok/err/warn the terminal green, error and yellow or the theme's
// own warning colour, and the syntax colours from the TextMate scopes keyword, string, constant.numeric,
// comment, entity.name.function, entity.name.type, variable and keyword.operator. Where a role has no
// rule in the file the role keeps expandBase()'s default instead of a colour made up here. Sonokai takes
// them from its Vim groups: Normal on its bg0, Keyword and Operator red, String yellow, Number purple,
// Function green, Type blue, Identifier orange, Macro purple, Delimiter the text colour, the menu
// selection (filled blue on bg0) as Run, the pop-up menu ground bg2 as the raised ground, VertSplit bg4.
// Three picks where the source has a choice: Cobalt2's error is its terminal red #ff628c (its error
// colour #a22929 is 1.75:1 on its blue); Synthwave's warning is its terminal yellow, as its
// editor warning is the green of its strings; Winter is Coming Dark Black keeps the grey Run button the
// theme gives it. Translucent source colours are stored as painted over the ground they are drawn on:
// Andromeda's comment #a0a1a7cc and button #00e8c5cc over #23262e are #87888f and #07c1a7, and Winter is
// Coming Light's side bar text #0d3464cc over #f3f3f3 is #3b5a81. Not added, and why, is in the commit message.
// The format holds opaque colours only, so a source colour with an alpha byte is stored as it paints
// over the ground its theme draws it on (over()): Ayu Light's border #6b7d8f1f on #fcfcfc is
// #eaedef; Vesper's comment #8b8b8b94 on #101010 is #575757; Poimandres' raised layer #30334080 and
// comment #767c9db0 on #1b1e28 are #262934 and #5a5f79; Vitesse Dark's text #dbd7caee, secondary
// text #dedcd590 and comment #758575dd on #121212 are #cecabe, #858480 and #687668; Vitesse Light's
// secondary text #393a3490 on #ffffff is #8f908c. Two picks where the source has no single colour:
// Poimandres' Run is its link and info blue #add7ff (its own button is a grey #303340) and its
// keywords are its storage blue #91b4d5 (plain keywords are body-text grey there); Nightfox's
// functions use blue #719cd6, the base its plugin brightens at run time.
// Where an official colour misses a contrast pair, readablePalette() lifts it at run time.

import { lift, luminance, over, type Palette, type Scheme } from "./contrast";

export type { Scheme };

/**
 * ExecFlow Electric Blue, light and dark: the default since 2026-11-18 (the owner picked "A:
 * Workbench" with "New default, move Signal users (Recommended)" that day). Its identity is the
 * About page's (src/styles/about-tokens.css, redesign 9's "Electric Blue", 2026-11-17) and the
 * Workbench mock's (.claude/design/editor9/a): graphite neutrals, one blue for the action (Run and
 * the checked controls), blue as ink for links and the location bars, and pink for focus (the
 * caret, the focus ring and typed input; the mock's "where the program is now"). Red marks errors
 * only. Every pair passes as designed, and every distinctness rule and region step holds
 * (separation "surface"), so the guard moves nothing.
 * Mapped onto the contract: the chrome (--surface) is the mock's surface (#ffffff, #141417), menus
 * and tooltips (--surface-raised) its raised step (#ffffff, #23232a), the region lines its hairline
 * (#dddde3, #24242b) and the card edges its strong hairline (#c6c6cf, #33333c). Forced by the
 * guard's rules, where the mock's own values miss one:
 *   - The code sits on the mock's ground (#f4f4f6, #0c0c0e), not its pane (#f7f7f9, #101013): the
 *     pane is 0.023 (light) and 0.018 (dark) OKLab from the chrome, and the chrome needs 0.03. The
 *     ground keeps the mock's order (code a step darker than the chrome) at 0.032 and 0.037.
 *   - The console is the chrome's ground (the mock's console is --surface; no dark console card,
 *     so no override like SIGNAL_CONSOLE), its run-log header a step off it (#ececf1, #1a1a1f).
 *   - Control edges (--border-strong) are the mock's node edge lifted to 3:1 on every ground
 *     (#747482 light as in the mock; dark #6a6a78 to #7a7a88, 3:1 on the raised #23232a).
 *   - Light danger #b42318 to #a02c0c, a darker and more orange red: 4.5:1 on a failed run's header,
 *     and 30 degrees of hue from the pink focus (the call-site marker is the danger red). Dark keeps
 *     the mock's #ff8f87.
 *   - Light syntax a step darker than the mock (keyword #8a4b0b to #7d4409, number #0b6b5e to
 *     #095c52) for selected text on the error line; dark comment #9a9aa6 for the same.
 *   - Dark text-muted #a0a0ac to #a5a5b0, so the colours also come back unmoved from a theme file's
 *     derived selected-row grounds (themes.test.ts), as Signal's did.
 * Syntax follows the mock: amber keywords, teal numbers, functions in the text colour; strings
 * green, types violet, macros as keywords, operators as punctuation. The four band tokens are
 * translucent (#rrggbbaa) so a selection shows through the cursor line and the error line.
 */
export const ELECTRIC_BLUE: Record<Scheme, Palette> = {
  light: {
    bg: "#f4f4f6", surface: "#ffffff", "surface-raised": "#ffffff", "terminal-bg": "#ffffff", "terminal-fg": "#111114", "runlog-bg": "#ececf1", divider: "#dddde3", border: "#c6c6cf", "border-strong": "#747482",
    text: "#111114", "text-secondary": "#3c3c45", "text-muted": "#55555f", "gutter-text": "#5c5c67",
    action: "#2f5fe8", "action-hover": "#2448c7", "on-action": "#ffffff", "control-on": "#2f5fe8",
    focus: "#be185d", selection: "#2f5fe81a", "list-selected": "#11111410", "active-line": "#11111408", location: "#2448c7",
    danger: "#a02c0c", warning: "#8a5300", success: "#17673f", info: "#0b6b5e",
    "error-band": "#e0402a2a", "call-site": "#a02c0c", "input-echo": "#be185d",
    link: "#2448c7",
    "syn-keyword": "#7d4409", "syn-string": "#285d24", "syn-number": "#095c52", "syn-comment": "#55555f", "syn-function": "#111114",
    "syn-type": "#6038b6", "syn-variable": "#1c1c21", "syn-operator": "#3a3a42", "syn-macro": "#7d4409", "syn-punctuation": "#3a3a42",
  },
  dark: {
    bg: "#0c0c0e", surface: "#141417", "surface-raised": "#23232a", "terminal-bg": "#141417", "terminal-fg": "#f2f2f5", "runlog-bg": "#1a1a1f", divider: "#24242b", border: "#33333c", "border-strong": "#7a7a88",
    text: "#f2f2f5", "text-secondary": "#c4c4ce", "text-muted": "#a5a5b0", "gutter-text": "#8c8c98",
    action: "#5b8cff", "action-hover": "#7fa6ff", "on-action": "#0c0c0e", "control-on": "#5b8cff",
    focus: "#f9a8d4", selection: "#5b8cff2e", "list-selected": "#f2f2f512", "active-line": "#f2f2f50a", location: "#7fa6ff",
    danger: "#ff8f87", warning: "#f2c46d", success: "#86d9a9", info: "#86d3c3",
    "error-band": "#ff4d4d30", "call-site": "#ff8f87", "input-echo": "#f9a8d4",
    link: "#7fa6ff",
    "syn-keyword": "#e2b987", "syn-string": "#a8d5a0", "syn-number": "#86d3c3", "syn-comment": "#9a9aa6", "syn-function": "#f2f2f5",
    "syn-type": "#c9b6ff", "syn-variable": "#e4e4ea", "syn-operator": "#c8c8d0", "syn-macro": "#e2b987", "syn-punctuation": "#c8c8d0",
  },
};

/**
 * ExecFlow Signal, light and dark (the default from 2026-10-25 until Electric Blue, 2026-11-18) (redesign 2, option a "Slate Signal", chosen 2026-10-25): cool
 * slate neutrals with a surface ladder (the chrome on --surface, the code on a near-white or
 * near-black sheet), one electric blue for the action, the location bars and checked controls, and a
 * teal focus apart from it (the caret, the focus ring and typed input). Red marks errors only. The
 * values are the guard-checked ones (the design round's tuned.json): every pair passes as designed
 * and every distinctness rule and region step holds (separation "surface"). The four band tokens are
 * translucent (#rrggbbaa) so a selection shows through the cursor line and the error line.
 * Workbench Pro (redesign 5, option a, chosen 2026-10-29) gave it the mockup's surface ladder (frame
 * --surface, code card --bg, raised --surface-raised), its edges, text levels, console and syntax
 * (.claude/design/redesign5/a/tokens.md). Kept from Signal, where the guard's own rules need it: the
 * teal focus (the mockup's blue focus is the Run colour), the dark pale-blue Run, and a cyan-blue
 * function colour (the mockup's is 4 degrees from Run; the rule wants 30). Tuned against the
 * stacked grounds the mockup did not draw (selected text on the error line): lighter selection and
 * error bands, comment, string, number and gutter a step darker in light, near-ink punctuation, and
 * text-muted one step from the mockup's (#5c636e light, #9aa2ae dark) so the colours also come back
 * unmoved from a theme file's derived selected-row grounds (themes.test.ts); the
 * dark card's edge #30363f stands 1.60:1 off the frame (the mockup's ring 1.37).
 */
export const SIGNAL: Record<Scheme, Palette> = {
  light: {
    bg: "#ffffff", surface: "#eceef2", "surface-raised": "#ffffff", "terminal-bg": "#f4f5f8", "terminal-fg": "#16191d", "runlog-bg": "#e9ecf0", divider: "#dde1e7", border: "#d6dbe2", "border-strong": "#7d8490",
    text: "#16191d", "text-secondary": "#444b56", "text-muted": "#575e69", "gutter-text": "#5f6670",
    action: "#2f5bea", "action-hover": "#2449c4", "on-action": "#ffffff", "control-on": "#2f5bea",
    focus: "#0b6e80", selection: "#2f5bea18", "list-selected": "#2f5bea17", "active-line": "#16191d08", location: "#2f5bea",
    danger: "#9d2025", warning: "#935100", success: "#2d7737", info: "#0e7490",
    "error-band": "#e5484d30", "call-site": "#c4282e", "input-echo": "#0b6e80",
    link: "#2448c8",
    "syn-keyword": "#7a2fc2", "syn-string": "#0c6c34", "syn-number": "#964500", "syn-comment": "#565c67", "syn-function": "#03648a",
    "syn-type": "#9a3a12", "syn-variable": "#16191d", "syn-operator": "#1f242b", "syn-macro": "#7a2fc2", "syn-punctuation": "#1f242b",
  },
  dark: {
    bg: "#15181d", surface: "#0b0d10", "surface-raised": "#262b33", "terminal-bg": "#0f1115", "terminal-fg": "#e5e8ed", "runlog-bg": "#14171c", divider: "#262b33", border: "#30363f", "border-strong": "#6f7785",
    text: "#e8ebef", "text-secondary": "#b9c0ca", "text-muted": "#a3aab5", "gutter-text": "#8c939f",
    action: "#7ea2ff", "action-hover": "#9ab6ff", "on-action": "#0b1020", "control-on": "#7ea2ff",
    focus: "#4fd1df", selection: "#2f5bea20", "list-selected": "#7ea2ff1c", "active-line": "#e8ebef0a", location: "#7ea2ff",
    danger: "#ff7b7b", warning: "#f5a35c", success: "#6fd08c", info: "#5bc6d6",
    "error-band": "#d42f3a30", "call-site": "#ff7b7b", "input-echo": "#4fd1df",
    link: "#9ab6ff",
    "syn-keyword": "#c99dff", "syn-string": "#86d6a0", "syn-number": "#f5b56e", "syn-comment": "#8d95a1", "syn-function": "#6cc4f0",
    "syn-type": "#f59b7a", "syn-variable": "#e3e6eb", "syn-operator": "#dadfe5", "syn-macro": "#c99dff", "syn-punctuation": "#dadfe5",
  },
};

/**
 * Signal light's output panel (Workbench Pro: the console is a dark card in both schemes). tokens.css
 * paints the panel with these values under Signal light, so every colour inside it (the log, the
 * run-log header, problems, the flowchart) is Signal dark's, on the mockup's two console grounds for
 * a light page. Signal light's own terminal tokens are what a light console would use; no Signal
 * view paints them.
 */
export const SIGNAL_CONSOLE: Palette = { ...SIGNAL.dark, "terminal-bg": "#12151a", "runlog-bg": "#181c22" };

/**
 * ExecFlow Deep Field, light and dark: three 12-step OKLCH scales per mode (sage-stone neutral,
 * spruce anchor, brass accent), gamut-mapped to sRGB. "Spruce is the product, brass is your hand,
 * red is an error": the action, location bars and links are spruce; focus, the caret, the text
 * selection and typed input are brass; red marks errors only. The four band tokens are translucent
 * (#rrggbbaa) so a selection shows through the cursor line and the error line.
 */
export const DEEP_FIELD: Record<Scheme, Palette> = {
  light: {
    bg: "#f8fbf9", surface: "#dbeee2", "surface-raised": "#fcfefd", "terminal-bg": "#e8f1ed", "terminal-fg": "#1f2421", "runlog-bg": "#f3f8f6", divider: "#adc0b4", border: "#c4d7cb", "border-strong": "#6d7a71",
    text: "#1f2421", "text-secondary": "#4b524d", "text-muted": "#565d58", "gutter-text": "#575e59",
    action: "#004f3a", "action-hover": "#00402f", "on-action": "#f8fbf9", "control-on": "#004f3a",
    focus: "#776100", selection: "#cdae5429", "list-selected": "#004f3a1c", "active-line": "#1f242108", location: "#004f3a",
    danger: "#ac262c", warning: "#a05300", success: "#377531", info: "#2a6d9c",
    "error-band": "#ff6e823b", "call-site": "#ac262c", "input-echo": "#776100",
    link: "#044a37",
    "syn-keyword": "#713882", "syn-string": "#2b652f", "syn-number": "#8d400c", "syn-comment": "#535b54", "syn-function": "#265496",
    "syn-type": "#066166", "syn-variable": "#272d29", "syn-operator": "#485966", "syn-macro": "#8f305a", "syn-punctuation": "#545b56",
  },
  dark: {
    bg: "#13201b", surface: "#152a22", "surface-raised": "#1e322a", "terminal-bg": "#0d1814", "terminal-fg": "#e9eae4", "runlog-bg": "#0d211a", divider: "#3b5047", border: "#2e423a", "border-strong": "#6d8178",
    text: "#e9eae4", "text-secondary": "#bdbfb8", "text-muted": "#abaea5", "gutter-text": "#999d95",
    action: "#b4dccb", "action-hover": "#caecde", "on-action": "#0d1814", "control-on": "#b4dccb",
    focus: "#e0c262", selection: "#b89c402b", "list-selected": "#b4dccb1c", "active-line": "#e9eae40a", location: "#b4dccb",
    danger: "#fc867f", warning: "#faa969", success: "#85cc7e", info: "#7eb8e6",
    "error-band": "#ba293b5c", "call-site": "#fc867f", "input-echo": "#e0c262",
    link: "#a8d7c4",
    "syn-keyword": "#d9a9e8", "syn-string": "#99d69a", "syn-number": "#f6ae86", "syn-comment": "#afb3a8", "syn-function": "#9cc4f8",
    "syn-type": "#8bd7da", "syn-variable": "#dfe0d9", "syn-operator": "#adc1cf", "syn-macro": "#f2a3c0", "syn-punctuation": "#b0b2aa",
  },
};

/**
 * ExecFlow Slate (v1's own theme, "Slate and Signal"), kept as a picker theme on contract v2.
 * Every v1 hex is kept where its role still exists (the azure Run, focus, links, location bars and
 * calls; the slate panels; its syntax colours). Forced changes only: a translucent active line (ink
 * at 3%, so a selection on the cursor line shows), the light Run label #fdfdff instead of pure
 * white, and its own error band (#be2323 at 14% light, a deeper red #ba293b at 36% dark). The new
 * roles follow expandBase()'s rules. Then the guard lifted what missed a pair on the new stacked
 * grounds, and the result is frozen here: light danger #be2323 to #a21e1e, gutter-text #6a727f to
 * #5a616c, and seven syntax colours by small steps (string, number, comment, function, type,
 * operator, punctuation); dark gutter-text #858d99 to #8b939e. 0.7.0: the selection became a
 * translucent tint that lands on the same colours over the code (#3a94ff at 20% over #fdfdff is
 * #d6e8ff; #2d84ed at 35% over #0e1217 is #193a62), instead of those opaque values.
 */
export const SLATE: Record<Scheme, Palette> = {
  light: {
    bg: "#fdfdff", surface: "#f6f8fa", "surface-raised": "#eff1f5", "terminal-bg": "#fdfdff", "terminal-fg": "#1a2029", "runlog-bg": "#eff1f5", divider: "#d6dbe3", border: "#d6dbe3", "border-strong": "#79818d",
    text: "#1a2029", "text-secondary": "#373e48", "text-muted": "#545b67", "gutter-text": "#5a616c",
    action: "#0062d4", "action-hover": "#0052b4", "on-action": "#fdfdff", "control-on": "#0062d4",
    focus: "#0062d4", selection: "#3a94ff33", "list-selected": "#1a20291a", "active-line": "#1a202908", location: "#0062d4",
    danger: "#a21e1e", warning: "#915b00", success: "#0a7e3a", info: "#545b67",
    "error-band": "#be232324", "call-site": "#be2323", "input-echo": "#1a2029",
    link: "#0062d4",
    "syn-keyword": "#7334a9", "syn-string": "#1d6525", "syn-number": "#884400", "syn-comment": "#4e555e", "syn-function": "#005899",
    "syn-type": "#755200", "syn-variable": "#232933", "syn-operator": "#205e6a", "syn-macro": "#9d2962", "syn-punctuation": "#50555c",
  },
  dark: {
    bg: "#0e1217", surface: "#14171d", "surface-raised": "#1b1f27", "terminal-bg": "#0b0e14", "terminal-fg": "#e9ebef", "runlog-bg": "#1b1f27", divider: "#313740", border: "#313740", "border-strong": "#676f7c",
    text: "#e9ebef", "text-secondary": "#caced6", "text-muted": "#abb1bc", "gutter-text": "#8b939e",
    action: "#60a7ff", "action-hover": "#85baff", "on-action": "#0e1217", "control-on": "#60a7ff",
    focus: "#60a7ff", selection: "#2d84ed59", "list-selected": "#e9ebef1a", "active-line": "#e9ebef08", location: "#60a7ff",
    danger: "#f97770", warning: "#f3b94c", success: "#64cf80", info: "#abb1bc",
    "error-band": "#ba293b5c", "call-site": "#f97770", "input-echo": "#e9ebef",
    link: "#60a7ff",
    "syn-keyword": "#c49bf3", "syn-string": "#90d281", "syn-number": "#f6ab6b", "syn-comment": "#a1acbb", "syn-function": "#71bfff",
    "syn-type": "#e9c769", "syn-variable": "#dadee5", "syn-operator": "#91c8d6", "syn-macro": "#ea91bc", "syn-punctuation": "#a5abb5",
  },
};

/** ExecFlow's own palettes (painted by tokens.css), by name. */
export type OwnPalette = "electric-blue" | "signal" | "deep-field" | "slate";
export const OWN: Record<OwnPalette, Record<Scheme, Palette>> = { "electric-blue": ELECTRIC_BLUE, signal: SIGNAL, "deep-field": DEEP_FIELD, slate: SLATE };
/**
 * The default theme's own palette (themes.ts DEFAULT_THEME_ID): what a palette theme with nothing
 * valid to paint falls back to, the Light and Dark that Capture snippet offers under a palette
 * theme, and Save as PDF's ink.
 */
export const DEFAULT_OWN: OwnPalette = "electric-blue";

/** Pocket Run's theme-file colours (a Pocket Run theme file loads here unchanged). */
export const BASE_TOKENS = [
  "paper", "sheet", "bar", "ink", "muted", "rule", "accent", "on-accent", "ok", "err", "warn",
  "syn-keyword", "syn-string", "syn-number", "syn-comment", "syn-def",
] as const;
export type BaseToken = (typeof BASE_TOKENS)[number];
/** Syntax colours a ExecFlow theme file may set too; otherwise they are derived. */
export const OPTIONAL_TOKENS = ["syn-type", "syn-variable", "syn-operator", "syn-macro", "syn-punctuation"] as const;
export type OptionalToken = (typeof OPTIONAL_TOKENS)[number];
export type BaseColors = Record<BaseToken, string> & Partial<Record<OptionalToken, string>>;

const b = (
  paper: string, sheet: string, bar: string, ink: string, muted: string, rule: string,
  accent: string, onAccent: string, ok: string, err: string, warn: string,
  keyword: string, string: string, number: string, comment: string, def: string,
): BaseColors => ({
  paper, sheet, bar, ink, muted, rule, accent, "on-accent": onAccent, ok, err, warn,
  "syn-keyword": keyword, "syn-string": string, "syn-number": number, "syn-comment": comment, "syn-def": def,
});

export type ThemeGroup = "codeeditor" | "popular" | "more" | "yours";

export interface PaletteTheme {
  id: string;
  name: string;
  scheme: Scheme;
  group: ThemeGroup;
  base: BaseColors;
}

export const POCKET_THEMES: readonly PaletteTheme[] = [
  { id: "high-contrast", name: "High contrast", scheme: "dark", group: "codeeditor", base: b("#050608", "#0a0c10", "#14171d", "#f7f9fb", "#c9d1db", "#5c6672", "#ffd60a", "#0a0c10", "#4ade80", "#ff8080", "#ffd60a", "#ff9ff3", "#fde68a", "#7dd3fc", "#b8c2cc", "#67e8f9") },
  { id: "github-dark", name: "GitHub-style Dark", scheme: "dark", group: "popular", base: b("#010409", "#0d1117", "#161b22", "#e6edf3", "#7d8590", "#30363d", "#238636", "#ffffff", "#3fb950", "#f85149", "#d29922", "#ff7b72", "#a5d6ff", "#79c0ff", "#8b949e", "#d2a8ff") },
  { id: "github-light", name: "GitHub-style Light", scheme: "light", group: "popular", base: b("#f6f8fa", "#ffffff", "#f6f8fa", "#1f2328", "#656d76", "#d0d7de", "#1f883d", "#ffffff", "#1a7f37", "#cf222e", "#9a6700", "#cf222e", "#0a3069", "#0550ae", "#6e7781", "#8250df") },
  { id: "one-dark-pro", name: "One Dark Pro", scheme: "dark", group: "popular", base: b("#21252b", "#282c34", "#1d1f23", "#abb2bf", "#7f848e", "#3e4452", "#61afef", "#282c34", "#8cc265", "#c24038", "#d19a66", "#c678dd", "#98c379", "#d19a66", "#7f848e", "#61afef") },
  { id: "dracula", name: "Dracula", scheme: "dark", group: "popular", base: b("#21222c", "#282a36", "#343746", "#f8f8f2", "#6272a4", "#44475a", "#bd93f9", "#282a36", "#50fa7b", "#ff5555", "#ffb86c", "#ff79c6", "#f1fa8c", "#ffb86c", "#6272a4", "#50fa7b") },
  { id: "tokyo-night", name: "Tokyo Night", scheme: "dark", group: "popular", base: b("#16161e", "#1a1b26", "#292e42", "#c0caf5", "#a9b1d6", "#3b4261", "#7aa2f7", "#1a1b26", "#9ece6a", "#db4b4b", "#e0af68", "#9d7cd8", "#9ece6a", "#ff9e64", "#565f89", "#7aa2f7") },
  { id: "tokyo-night-storm", name: "Tokyo Night Storm", scheme: "dark", group: "popular", base: b("#1f2335", "#24283b", "#292e42", "#c0caf5", "#a9b1d6", "#3b4261", "#7aa2f7", "#24283b", "#9ece6a", "#db4b4b", "#e0af68", "#9d7cd8", "#9ece6a", "#ff9e64", "#565f89", "#7aa2f7") },
  { id: "tokyo-night-day", name: "Tokyo Night Day", scheme: "light", group: "popular", base: b("#d0d5e3", "#e1e2e7", "#c4c8da", "#3760bf", "#6172b0", "#a8aecb", "#2e7de9", "#e1e2e7", "#587539", "#c64343", "#8c6c3e", "#7847bd", "#587539", "#b15c00", "#848cb5", "#2e7de9") },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", scheme: "dark", group: "popular", base: b("#11111b", "#1e1e2e", "#181825", "#cdd6f4", "#a6adc8", "#313244", "#cba6f7", "#11111b", "#a6e3a1", "#f38ba8", "#f9e2af", "#cba6f7", "#a6e3a1", "#fab387", "#9399b2", "#89b4fa") },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato", scheme: "dark", group: "popular", base: b("#181926", "#24273a", "#1e2030", "#cad3f5", "#a5adcb", "#363a4f", "#c6a0f6", "#181926", "#a6da95", "#ed8796", "#eed49f", "#c6a0f6", "#a6da95", "#f5a97f", "#939ab7", "#8aadf4") },
  { id: "catppuccin-frappe", name: "Catppuccin Frappe", scheme: "dark", group: "popular", base: b("#232634", "#303446", "#292c3c", "#c6d0f5", "#a5adce", "#414559", "#ca9ee6", "#232634", "#a6d189", "#e78284", "#e5c890", "#ca9ee6", "#a6d189", "#ef9f76", "#949cbb", "#8caaee") },
  { id: "catppuccin-latte", name: "Catppuccin Latte", scheme: "light", group: "popular", base: b("#dce0e8", "#eff1f5", "#e6e9ef", "#4c4f69", "#6c6f85", "#ccd0da", "#8839ef", "#eff1f5", "#40a02b", "#d20f39", "#df8e1d", "#8839ef", "#40a02b", "#fe640b", "#7c7f93", "#1e66f5") },
  { id: "rose-pine", name: "Rose Pine", scheme: "dark", group: "more", base: b("#191724", "#191724", "#1f1d2e", "#e0def4", "#908caa", "#403d52", "#ebbcba", "#191724", "#9ccfd8", "#eb6f92", "#f6c177", "#31748f", "#f6c177", "#ebbcba", "#6e6a86", "#ebbcba") },
  { id: "rose-pine-moon", name: "Rose Pine Moon", scheme: "dark", group: "more", base: b("#232136", "#232136", "#2a273f", "#e0def4", "#908caa", "#44415a", "#ea9a97", "#232136", "#9ccfd8", "#eb6f92", "#f6c177", "#3e8fb0", "#f6c177", "#ea9a97", "#6e6a86", "#ea9a97") },
  { id: "rose-pine-dawn", name: "Rose Pine Dawn", scheme: "light", group: "more", base: b("#faf4ed", "#faf4ed", "#fffaf3", "#464261", "#797593", "#dfdad9", "#d7827e", "#faf4ed", "#56949f", "#b4637a", "#ea9d34", "#286983", "#ea9d34", "#d7827e", "#9893a5", "#d7827e") },
  { id: "nord", name: "Nord", scheme: "dark", group: "more", base: b("#2e3440", "#2e3440", "#3b4252", "#d8dee9", "#616e88", "#4c566a", "#88c0d0", "#2e3440", "#a3be8c", "#bf616a", "#ebcb8b", "#81a1c1", "#a3be8c", "#b48ead", "#616e88", "#88c0d0") },
  { id: "gruvbox-dark", name: "Gruvbox Dark", scheme: "dark", group: "more", base: b("#1d2021", "#282828", "#3c3836", "#ebdbb2", "#a89984", "#504945", "#fe8019", "#282828", "#b8bb26", "#fb4934", "#fabd2f", "#fb4934", "#b8bb26", "#d3869b", "#928374", "#b8bb26") },
  { id: "gruvbox-light", name: "Gruvbox Light", scheme: "light", group: "more", base: b("#f9f5d7", "#fbf1c7", "#ebdbb2", "#3c3836", "#7c6f64", "#d5c4a1", "#af3a03", "#fbf1c7", "#79740e", "#9d0006", "#b57614", "#9d0006", "#79740e", "#8f3f71", "#928374", "#79740e") },
  { id: "kanagawa", name: "Kanagawa", scheme: "dark", group: "more", base: b("#16161d", "#1f1f28", "#2a2a37", "#dcd7ba", "#c8c093", "#363646", "#7e9cd8", "#16161d", "#98bb6c", "#e82424", "#ff9e3b", "#957fb8", "#98bb6c", "#d27e99", "#727169", "#7e9cd8") },
  { id: "kanagawa-dragon", name: "Kanagawa Dragon", scheme: "dark", group: "more", base: b("#0d0c0c", "#181616", "#282727", "#c5c9c5", "#c8c093", "#393836", "#8ba4b0", "#0d0c0c", "#98bb6c", "#e82424", "#ff9e3b", "#8992a7", "#8a9a7b", "#a292a3", "#737c73", "#8ba4b0") },
  { id: "kanagawa-lotus", name: "Kanagawa Lotus", scheme: "light", group: "more", base: b("#d5cea3", "#f2ecbc", "#e7dba0", "#545464", "#43436c", "#e4d794", "#4d699b", "#d5cea3", "#6f894e", "#e82424", "#e98a00", "#624c83", "#6f894e", "#b35b79", "#8a8980", "#4d699b") },
  { id: "everforest-dark", name: "Everforest Dark", scheme: "dark", group: "more", base: b("#232a2e", "#2d353b", "#343f44", "#d3c6aa", "#9da9a0", "#4f585e", "#a7c080", "#2d353b", "#a7c080", "#e67e80", "#dbbc7f", "#e67e80", "#a7c080", "#d699b6", "#859289", "#a7c080") },
  { id: "everforest-light", name: "Everforest Light", scheme: "light", group: "more", base: b("#efebd4", "#fdf6e3", "#f4f0d9", "#5c6a72", "#829181", "#e0dcc7", "#8da101", "#fdf6e3", "#8da101", "#f85552", "#dfa000", "#f85552", "#8da101", "#df69ba", "#939f91", "#8da101") },
  { id: "ayu-dark", name: "Ayu Dark", scheme: "dark", group: "more", base: b("#0d1017", "#10141c", "#141821", "#bfbdb6", "#5a6378", "#1b1f29", "#e6b450", "#765b24", "#70bf56", "#d95757", "#e6b450", "#ff8f40", "#aad94c", "#d2a6ff", "#5a6673", "#ffb454") },
  { id: "ayu-mirage", name: "Ayu Mirage", scheme: "dark", group: "more", base: b("#1f2430", "#242936", "#282e3b", "#cccac2", "#707a8c", "#171b24", "#ffcc66", "#735923", "#87d96c", "#ff6666", "#ffcc66", "#ffa659", "#d5ff80", "#dfbfff", "#6e7c8f", "#ffcd66") },
  { id: "ayu-light", name: "Ayu Light", scheme: "light", group: "more", base: b("#f8f9fa", "#fcfcfc", "#fafafa", "#5c6166", "#828e9f", "#eaedef", "#f29718", "#7e4b01", "#6cbf43", "#e65050", "#f29718", "#fa8532", "#86b300", "#a37acc", "#adaeb1", "#eba400") },
  { id: "night-owl", name: "Night Owl", scheme: "dark", group: "more", base: b("#011627", "#011627", "#0b2942", "#d6deeb", "#89a4bb", "#5f7e97", "#7e57c2", "#ffffff", "#22da6e", "#ef5350", "#ffeb95", "#c792ea", "#ecc48d", "#f78c6c", "#637777", "#82aaff") },
  { id: "solarized-dark", name: "Solarized Dark", scheme: "dark", group: "more", base: b("#002b36", "#002b36", "#073642", "#839496", "#586e75", "#073642", "#268bd2", "#002b36", "#859900", "#dc322f", "#b58900", "#859900", "#2aa198", "#2aa198", "#586e75", "#268bd2") },
  { id: "solarized-light", name: "Solarized Light", scheme: "light", group: "more", base: b("#fdf6e3", "#fdf6e3", "#eee8d5", "#657b83", "#93a1a1", "#eee8d5", "#268bd2", "#002b36", "#859900", "#dc322f", "#b58900", "#859900", "#2aa198", "#2aa198", "#93a1a1", "#268bd2") },
  { id: "vesper", name: "Vesper", scheme: "dark", group: "more", base: b("#101010", "#101010", "#161616", "#ffffff", "#a0a0a0", "#282828", "#ffc799", "#000000", "#99ffe4", "#ff8080", "#ffc799", "#a0a0a0", "#99ffe4", "#ffc799", "#575757", "#ffc799") },
  { id: "poimandres", name: "Poimandres", scheme: "dark", group: "more", base: b("#1b1e28", "#1b1e28", "#262934", "#a6accd", "#767c9d", "#303340", "#add7ff", "#1b1e28", "#5de4c7", "#d0679d", "#fffac2", "#91b4d5", "#5de4c7", "#5de4c7", "#5a5f79", "#add7ff") },
  { id: "vitesse-dark", name: "Vitesse Dark", scheme: "dark", group: "more", base: b("#121212", "#121212", "#181818", "#cecabe", "#858480", "#191919", "#4d9375", "#121212", "#4d9375", "#cb7676", "#d4976c", "#4d9375", "#c98a7d", "#4c9a91", "#687668", "#80a665") },
  { id: "vitesse-light", name: "Vitesse Light", scheme: "light", group: "more", base: b("#ffffff", "#ffffff", "#f7f7f7", "#393a34", "#8f908c", "#f0f0f0", "#1c6b48", "#ffffff", "#1e754f", "#ab5959", "#a65e2b", "#1e754f", "#b56959", "#2f798a", "#a0ada0", "#59873a") },
  { id: "flexoki-dark", name: "Flexoki Dark", scheme: "dark", group: "more", base: b("#100f0f", "#100f0f", "#1c1b1a", "#cecdc3", "#878580", "#343331", "#3aa99f", "#100f0f", "#879a39", "#d14d41", "#da702c", "#879a39", "#3aa99f", "#8b7ec8", "#878580", "#da702c") },
  { id: "flexoki-light", name: "Flexoki Light", scheme: "light", group: "more", base: b("#fffcf0", "#fffcf0", "#f2f0e5", "#100f0f", "#6f6e69", "#dad8ce", "#24837b", "#fffcf0", "#66800b", "#af3029", "#bc5215", "#66800b", "#24837b", "#5e409d", "#6f6e69", "#bc5215") },
  { id: "nightfox", name: "Nightfox", scheme: "dark", group: "more", base: b("#131a24", "#192330", "#212e3f", "#cdcecf", "#aeafb0", "#39506d", "#719cd6", "#131a24", "#81b29a", "#c94f6d", "#dbc074", "#9d79d6", "#81b29a", "#f4a261", "#738091", "#719cd6") },
  { id: "horizon", name: "Horizon", scheme: "dark", group: "more", base: { ...b("#1a1c23", "#1c1e26", "#2e303e", "#d5d8da", "#4c4d53", "#2e303e", "#e95378", "#1c1e26", "#29d398", "#f43e5c", "#fab795", "#b877db", "#fab795", "#f09483", "#4c4d53", "#25b0bc"), "syn-type": "#fac29a", "syn-variable": "#e95678" } },
  { id: "horizon-bright", name: "Horizon Bright", scheme: "light", group: "more", base: { ...b("#fdf0ed", "#fdf0ed", "#f9cbbe", "#06060c", "#989190", "#f9cbbe", "#e84a72", "#06060c", "#29d398", "#f43e5c", "#fab795", "#8a31b9", "#f6661e", "#dc3318", "#989190", "#1d8991"), "syn-type": "#f77d26", "syn-variable": "#da103f" } },
  { id: "material", name: "Material", scheme: "dark", group: "more", base: { ...b("#1a2327", "#263238", "#2c3b41", "#eeffff", "#546e7a", "#37474f", "#82aaff", "#263238", "#c3e88d", "#ff5370", "#ffcb6b", "#c792ea", "#c3e88d", "#f78c6c", "#546e7a", "#82aaff"), "syn-type": "#ffcb6b", "syn-operator": "#89ddff" } },
  { id: "material-palenight", name: "Material Palenight", scheme: "dark", group: "more", base: { ...b("#1c1f2b", "#292d3e", "#343b51", "#a6accd", "#676e95", "#4e5579", "#82aaff", "#292d3e", "#c3e88d", "#ff5370", "#ffcb6b", "#c792ea", "#c3e88d", "#f78c6c", "#676e95", "#82aaff"), "syn-type": "#ffcb6b", "syn-operator": "#89ddff" } },
  { id: "material-ocean", name: "Material Ocean", scheme: "dark", group: "more", base: { ...b("#0a0c12", "#0f111a", "#1f2233", "#8f93a2", "#464b5d", "#3b3f51", "#82aaff", "#0f111a", "#c3e88d", "#ff5370", "#ffcb6b", "#c792ea", "#c3e88d", "#f78c6c", "#464b5d", "#82aaff"), "syn-type": "#ffcb6b", "syn-operator": "#89ddff" } },
  { id: "material-darker", name: "Material Darker", scheme: "dark", group: "more", base: { ...b("#171717", "#212121", "#2c2c2c", "#eeffff", "#545454", "#424242", "#82aaff", "#212121", "#c3e88d", "#ff5370", "#ffcb6b", "#c792ea", "#c3e88d", "#f78c6c", "#545454", "#82aaff"), "syn-type": "#ffcb6b", "syn-operator": "#89ddff" } },
  { id: "material-lighter", name: "Material Lighter", scheme: "light", group: "more", base: { ...b("#ecf0f1", "#fafafa", "#ebf4f3", "#90a4ae", "#90a4ae", "#b0bec5", "#6182b8", "#fafafa", "#91b859", "#e53935", "#ffb62c", "#7c4dff", "#91b859", "#f76d47", "#90a4ae", "#6182b8"), "syn-type": "#ffb62c", "syn-operator": "#39adb5" } },
  { id: "synthwave-84", name: "SynthWave '84", scheme: "dark", group: "more", base: { ...b("#241b2f", "#262335", "#2a2139", "#ffffff", "#848bbd", "#495495", "#614d85", "#ffffff", "#72f1b8", "#fe4450", "#f3e70f", "#fede5d", "#ff8b39", "#f97e72", "#848bbd", "#36f9f6"), "syn-type": "#fe4450", "syn-variable": "#ff7edb", "syn-operator": "#fede5d", "syn-macro": "#72f1b8", "syn-punctuation": "#b6b1b1" } },
  { id: "cobalt2", name: "Cobalt2", scheme: "dark", group: "more", base: { ...b("#15232d", "#193549", "#1f4662", "#ffffff", "#aaaaaa", "#0d3a58", "#0088ff", "#ffffff", "#3ad900", "#ff628c", "#ffc600", "#ff9d00", "#a5ff90", "#ff628c", "#0088ff", "#ffc600"), "syn-type": "#ffc600", "syn-variable": "#e1efff", "syn-operator": "#ff9d00", "syn-macro": "#9effff", "syn-punctuation": "#e1efff" } },
  { id: "winter-is-coming-dark-blue", name: "Winter is Coming Dark Blue", scheme: "dark", group: "more", base: { ...b("#011627", "#011627", "#0b2942", "#a7dbf7", "#7799bb", "#122d42", "#03648a", "#ffffff", "#22da6e", "#ef5350", "#ffca28", "#00bff9", "#bcf0c0", "#8dec95", "#999999", "#87aff4"), "syn-type": "#d29ffc", "syn-variable": "#a4ceee", "syn-operator": "#00bff9", "syn-punctuation": "#ffffff" } },
  { id: "winter-is-coming-dark-black", name: "Winter is Coming Dark Black", scheme: "dark", group: "more", base: { ...b("#282822", "#282822", "#0b2942", "#a7dbf7", "#7799bb", "#122d42", "#4f4f4f", "#ffffff", "#22da6e", "#ef5350", "#ffca28", "#00bff9", "#bcf0c0", "#8dec95", "#999999", "#87aff4"), "syn-type": "#d29ffc", "syn-variable": "#a4ceee", "syn-operator": "#00bff9", "syn-punctuation": "#ffffff" } },
  { id: "winter-is-coming-light", name: "Winter is Coming Light", scheme: "light", group: "more", base: { ...b("#f3f3f3", "#ffffff", "#dddddd", "#236ebf", "#3b5a81", "#e3e3e3", "#03648a", "#ffffff", "#08916a", "#ef5350", "#c5a332", "#0991b6", "#a44185", "#174781", "#357b42", "#b1108e"), "syn-type": "#0444ac", "syn-variable": "#2f86d2", "syn-operator": "#7b30d0", "syn-punctuation": "#3e3e3e" } },
  { id: "aura-dark", name: "Aura Dark", scheme: "dark", group: "more", base: { ...b("#110f18", "#15141b", "#2e2b38", "#edecee", "#6d6d6d", "#2e2b38", "#61ffca", "#15141b", "#61ffca", "#ff6767", "#ffca85", "#a277ff", "#61ffca", "#61ffca", "#6d6d6d", "#ffca85"), "syn-type": "#82e2ff", "syn-variable": "#edecee", "syn-operator": "#a277ff", "syn-punctuation": "#f694ff" } },
  { id: "aura-soft-dark", name: "Aura Soft Dark", scheme: "dark", group: "more", base: { ...b("#1c1b22", "#21202e", "#2e2b38", "#edecee", "#6d6d6d", "#2e2b38", "#61ffca", "#21202e", "#61ffca", "#ff6767", "#ffca85", "#a277ff", "#61ffca", "#61ffca", "#6d6d6d", "#ffca85"), "syn-type": "#82e2ff", "syn-variable": "#edecee", "syn-operator": "#a277ff", "syn-punctuation": "#f694ff" } },
  { id: "andromeda", name: "Andromeda", scheme: "dark", group: "more", base: { ...b("#20232a", "#23262e", "#2b303b", "#d5ced9", "#999999", "#1b1d23", "#07c1a7", "#20232b", "#96e072", "#fc644d", "#ff9f2e", "#c74ded", "#96e072", "#f39c12", "#87888f", "#ffe66d"), "syn-type": "#ffe66d", "syn-variable": "#00e8c6", "syn-operator": "#ee5d43" } },
  { id: "sonokai", name: "Sonokai", scheme: "dark", group: "more", base: { ...b("#222327", "#2c2e34", "#363944", "#e2e2e3", "#7f8490", "#414550", "#85d3f2", "#2c2e34", "#9ed072", "#fc5d7c", "#e7c664", "#fc5d7c", "#e7c664", "#b39df3", "#7f8490", "#9ed072"), "syn-type": "#76cce0", "syn-variable": "#f39660", "syn-operator": "#fc5d7c", "syn-macro": "#b39df3", "syn-punctuation": "#e2e2e3" } },
  { id: "sonokai-atlantis", name: "Sonokai Atlantis", scheme: "dark", group: "more", base: { ...b("#24272e", "#2a2f38", "#373c4b", "#e1e3e4", "#828a9a", "#424b5b", "#7ad5f1", "#2a2f38", "#9dd274", "#ff6578", "#eacb64", "#ff6578", "#eacb64", "#ba9cf3", "#828a9a", "#9dd274"), "syn-type": "#72cce8", "syn-variable": "#f69c5e", "syn-operator": "#ff6578", "syn-macro": "#ba9cf3", "syn-punctuation": "#e1e3e4" } },
  { id: "sonokai-andromeda", name: "Sonokai Andromeda", scheme: "dark", group: "more", base: { ...b("#252630", "#2b2d3a", "#363a4e", "#e1e3e4", "#7e8294", "#3f445b", "#77d5f0", "#2b2d3a", "#9ed06c", "#fb617e", "#edc763", "#fb617e", "#edc763", "#bb97ee", "#7e8294", "#9ed06c"), "syn-type": "#6dcae8", "syn-variable": "#f89860", "syn-operator": "#fb617e", "syn-macro": "#bb97ee", "syn-punctuation": "#e1e3e4" } },
  { id: "sonokai-shusia", name: "Sonokai Shusia", scheme: "dark", group: "more", base: { ...b("#211f21", "#2d2a2e", "#3b383e", "#e3e1e4", "#848089", "#49464e", "#78dce8", "#2d2a2e", "#9ecd6f", "#f85e84", "#e5c463", "#f85e84", "#e5c463", "#ab9df2", "#848089", "#9ecd6f"), "syn-type": "#7accd7", "syn-variable": "#ef9062", "syn-operator": "#f85e84", "syn-macro": "#ab9df2", "syn-punctuation": "#e3e1e4" } },
  { id: "sonokai-maia", name: "Sonokai Maia", scheme: "dark", group: "more", base: { ...b("#21282c", "#273136", "#353f46", "#e1e2e3", "#82878b", "#414b53", "#7cd5f1", "#273136", "#9cd57b", "#f76c7c", "#e3d367", "#f76c7c", "#e3d367", "#baa0f8", "#82878b", "#9cd57b"), "syn-type": "#78cee9", "syn-variable": "#f3a96a", "syn-operator": "#f76c7c", "syn-macro": "#baa0f8", "syn-punctuation": "#e1e2e3" } },
  { id: "sonokai-espresso", name: "Sonokai Espresso", scheme: "dark", group: "more", base: { ...b("#242120", "#312c2b", "#413937", "#e4e3e1", "#90817b", "#4e433f", "#85dad2", "#312c2b", "#a6cd77", "#f86882", "#f0c66f", "#f86882", "#f0c66f", "#9fa0e1", "#90817b", "#a6cd77"), "syn-type": "#81d0c9", "syn-variable": "#f08d71", "syn-operator": "#f86882", "syn-macro": "#9fa0e1", "syn-punctuation": "#e4e3e1" } },
];

/** "#rrggbb" plus an alpha byte, for the four band tokens that may be translucent. */
const alpha = (hex: string, a: number) => `${hex}${Math.round(a * 255).toString(16).padStart(2, "0")}`;

/**
 * Maps Pocket Run's 16 colours onto ExecFlow's contract v2. Pocket Run's "sheet" is the editor
 * (ExecFlow's --bg), "paper" the page behind it (the sidebar here, and the program's terminal),
 * "bar" its header strips (floating layers and the run-log header). The colours Pocket Run doesn't
 * have are derived the way CSS color-mix() would (over()):
 *   action, location, control-on   = accent; action-hover: accent moved 15% away from its label
 *   link            accent lifted to 4.5:1 on the three panels
 *   focus           = ink (distinct from a chromatic accent, and 3:1 or more everywhere)
 *   text-secondary  ink 50% over muted, lifted to 4.5:1 on the three panels; info = muted
 *   selection       accent at 18% alpha (a tint, never a solid band); active-line ink at 4% alpha;
 *   list-selected   ink at 10% alpha; error-band err at 14% alpha; call-site = err
 *   input-echo      = ink; divider = rule
 *   border-strong   80% muted over the editor, lifted to 3:1
 *   syn-function    = syn-def (Pocket Run colours calls and definitions with it)
 *   syn-type/macro  = syn-keyword (most of these themes colour int/char and #include like keywords)
 *   syn-variable/operator = ink, syn-punctuation = muted
 * readablePalette() then lifts anything still under its contrast pair. The theme-file format does
 * not change.
 */
export function expandBase(base: BaseColors): Palette {
  const bg = base.sheet;
  const panels = [bg, base.paper, base.bar];
  return {
    bg,
    surface: base.paper,
    "surface-raised": base.bar,
    "terminal-bg": base.paper,
    "terminal-fg": base.ink,
    "runlog-bg": base.bar,
    divider: base.rule,
    border: base.rule,
    "border-strong": lift(over(bg, base.muted, 0.8), panels, 3),
    text: base.ink,
    "text-secondary": lift(over(base.muted, base.ink, 0.5), panels, 4.5),
    "text-muted": base.muted,
    "gutter-text": base.muted,
    action: base.accent,
    // Away from the label, so the hovered Run button reads at least as well as the resting one.
    "action-hover": over(base.accent, luminance(base["on-accent"]) > 0.18 ? "#000000" : "#ffffff", 0.15),
    "on-action": base["on-accent"],
    "control-on": base.accent,
    focus: base.ink,
    selection: alpha(base.accent, 0.18),
    "list-selected": alpha(base.ink, 0.1),
    "active-line": alpha(base.ink, 0.04),
    location: base.accent,
    danger: base.err,
    warning: base.warn,
    success: base.ok,
    info: base.muted,
    "error-band": alpha(base.err, 0.14),
    "call-site": base.err,
    "input-echo": base.ink,
    link: lift(base.accent, panels, 4.5),
    "syn-keyword": base["syn-keyword"],
    "syn-string": base["syn-string"],
    "syn-number": base["syn-number"],
    "syn-comment": base["syn-comment"],
    "syn-function": base["syn-def"],
    "syn-type": base["syn-type"] ?? base["syn-keyword"],
    "syn-variable": base["syn-variable"] ?? base.ink,
    "syn-operator": base["syn-operator"] ?? base.ink,
    "syn-macro": base["syn-macro"] ?? base["syn-keyword"],
    "syn-punctuation": base["syn-punctuation"] ?? base.muted,
  };
}

/** The other way round, for "Get template": a theme file that reproduces `p`. */
export function baseOf(p: Palette): BaseColors {
  return {
    paper: p.surface, sheet: p.bg, bar: p["surface-raised"], ink: p.text, muted: p["text-muted"], rule: p.border,
    accent: p.action, "on-accent": p["on-action"], ok: p.success, err: p.danger, warn: p.warning,
    "syn-keyword": p["syn-keyword"], "syn-string": p["syn-string"], "syn-number": p["syn-number"],
    "syn-comment": p["syn-comment"], "syn-def": p["syn-function"],
    "syn-type": p["syn-type"], "syn-variable": p["syn-variable"], "syn-operator": p["syn-operator"],
    "syn-macro": p["syn-macro"], "syn-punctuation": p["syn-punctuation"],
  };
}
