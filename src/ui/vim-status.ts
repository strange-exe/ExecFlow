// The Vim keys' mode in the status bar (Developer profile): its name as Vim shows it, and a polite
// announcement for screen readers that never spams. Vim users switch modes many times a minute
// (i, a word, Esc), so only a mode that has settled for a moment is said, only when it differs from
// the last one said, and never the mode the keys start in (the status bar shows that one).
// Kept apart from the Vim chunk (src/editor/vim-mode.ts) so it is tested without a browser.

export type VimMode = "normal" | "insert" | "visual" | "visual line" | "visual block" | "replace";

export const VIM_MODE_TEXT: Readonly<Record<VimMode, string>> = {
  normal: "NORMAL",
  insert: "INSERT",
  visual: "VISUAL",
  "visual line": "VISUAL LINE",
  "visual block": "VISUAL BLOCK",
  replace: "REPLACE",
};

/** The mode a codemirror-vim "vim-mode-change" event names (6.4.0: mode, and subMode for Visual). */
export function modeFromEvent(e: { mode?: unknown; subMode?: unknown } | null | undefined): VimMode {
  switch (e?.mode) {
    case "insert":
      return "insert";
    case "replace":
      return "replace";
    case "visual":
      return e.subMode === "linewise" ? "visual line" : e.subMode === "blockwise" ? "visual block" : "visual";
    default:
      return "normal";
  }
}

/** How long a mode must hold before it is said (ms): longer than an i, a word and an Esc typed quickly. */
export const SETTLE_MS = 600;

interface Timers {
  set(run: () => void, ms: number): number;
  clear(id: number): void;
}

const windowTimers: Timers = { set: (run, ms) => window.setTimeout(run, ms), clear: (id) => window.clearTimeout(id) };

export function createModeAnnouncer(say: (text: string) => void, delay = SETTLE_MS, timers: Timers = windowTimers) {
  /** The mode last said, or the starting mode; null until the first report after a reset. */
  let said: VimMode | null = null;
  let timer = 0;
  const stop = () => {
    if (timer) timers.clear(timer);
    timer = 0;
  };
  return {
    report(mode: VimMode) {
      stop();
      if (said === null) {
        said = mode;
        return;
      }
      if (mode === said) return;
      timer = timers.set(() => {
        timer = 0;
        said = mode;
        const text = VIM_MODE_TEXT[mode];
        say(`${text.charAt(0)}${text.slice(1).toLowerCase()} mode`);
      }, delay);
    },
    /** The keys were turned off (or on again): forget the last mode, and say nothing pending. */
    reset() {
      stop();
      said = null;
    },
  };
}
