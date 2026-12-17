// The Vim keys (Developer profile, Settings > Editor > Vim keys): @replit/codemirror-vim 6.4.0, in
// a chunk of its own that only a visit with the keys on fetches (src/ui/vim-keys.ts imports it; the
// service worker precaches it with the other chunks, so it works offline). EditorManager.setKeys
// puts the extension in every file's keysConf.
//
// The package's keydown handler runs before the editor's keymaps (its README: "make sure vim is
// included before other keymaps"), so this whole extension is Prec.highest. Keys and conflicts:
// - Esc leaves Insert or Visual mode. In Normal mode Vim lets Esc through (codemirror-vim-core
//   handleEsc), CodeMirror arms "Escape then Tab", and Tab leaves the editor: the app's way out
//   (WCAG 2.1.2) still holds, one Esc later from Insert mode (e2e/vim.spec.ts proves it).
// - With the suggestion list open, Esc closes the list first (as without Vim: extensions.ts
//   ESCAPE_KEY); the next Esc leaves Insert mode.
// - Ctrl+Enter, Ctrl+S, F1, Ctrl+M and the app's other keys are not Vim keys: they pass through.
//   Ctrl+P is Vim's "up" in Normal mode; it is taken out here, so it stays the app's search.
// - Vim's Normal-mode Ctrl keys that the editor also uses are listed in the Shortcuts list
//   (shortcuts.ts vimGroup).
import { closeCompletion, completionStatus, currentCompletions } from "@codemirror/autocomplete";
import { Prec, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import { modeFromEvent, type VimMode } from "../ui/vim-status";
import { forgetWaiting } from "./late-data";

// The default <C-p> mapping has no context (Normal and Visual mode), which unmap matches with an
// undefined one (codemirror-vim-core 0.1.0 exCommandDispatcher.unmap); its typings say string.
Vim.unmap("<C-p>", undefined as unknown as string);

/**
 * Esc with the suggestion list on screen closes the list and stops there (before Vim sees the key).
 * A suggestion still being worked out, with nothing shown (after "# ", say), is dropped quietly and
 * the Esc goes on to Vim: an Esc that seems to do nothing would keep a person in Insert mode.
 */
const listFirst = EditorView.domEventHandlers({
  keydown(e, view) {
    if (e.key !== "Escape" || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false;
    // Data a suggestion was waiting for doesn't open the list after Escape (late-data.ts).
    forgetWaiting(view);
    const shown = currentCompletions(view.state).length > 0;
    if (completionStatus(view.state) !== null) closeCompletion(view);
    return shown;
  },
});

/**
 * Vim's block cursor and command line in the theme's tokens (the package draws them in #ff9696 and
 * the system monospace): the cursor is the selection's fill with the caret's --focus edge, so the
 * letter under it keeps its own colour on a pair the themes already check (code on --selection).
 */
const vimTheme = EditorView.theme({
  ".cm-fat-cursor": { background: "var(--selection)", outline: "1px solid var(--focus)", outlineOffset: "-1px" },
  "&:not(.cm-focused) .cm-fat-cursor": { background: "none", outline: "1px solid var(--focus)" },
  ".cm-vim-panel": { fontFamily: "var(--font-code)", minHeight: "24px", padding: "2px 10px", alignItems: "center" },
  ".cm-vim-panel input": { color: "var(--text)", font: "inherit" },
});

/**
 * Reports the mode on the editor element (data-vim, for tests) and to `onMode`. codemirror-vim
 * makes its CodeMirror adapter (getCM) in its own plugin's constructor, which runs first (it is
 * earlier in the extension). A new state (another file) starts again in Normal mode.
 */
function modeReporter(onMode: (mode: VimMode) => void): Extension {
  return ViewPlugin.define((view) => {
    const cm = getCM(view);
    const show = (mode: VimMode) => {
      view.dom.dataset.vim = mode;
      onMode(mode);
    };
    const changed = (e: unknown) => show(modeFromEvent(e as { mode?: unknown; subMode?: unknown }));
    show("normal");
    cm?.on("vim-mode-change", changed);
    return {
      destroy() {
        cm?.off("vim-mode-change", changed);
        delete view.dom.dataset.vim;
      },
    };
  });
}

/** The Vim keys, for EditorManager.setKeys. Build it once: compartments compare by identity. */
export function vimKeys(onMode: (mode: VimMode) => void): Extension {
  // Order matters inside the one precedence: listFirst's Esc before Vim's handler, and this theme
  // mounted after the package's own (a later style module wins at equal specificity).
  return Prec.highest([listFirst, vimTheme, vim(), modeReporter(onMode)]);
}
