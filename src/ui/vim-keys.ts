// Turns the Vim keys on and off as Settings says (vimKeysOn: the Developer profile and the switch),
// for every open file, and shows their mode in the status bar. The Vim chunk
// (src/editor/vim-mode.ts) is fetched the first time the keys are on with the editor loaded, never
// on a learner's visit. Off, the editor's keys and the status bar are exactly as before.
import type { Extension } from "@codemirror/state";
import type { EditorManager } from "../editor/editor-manager";
import { isMac } from "./dom";
import { vimKeysOn, type SettingsStore } from "./settings";
import { createModeAnnouncer, VIM_MODE_TEXT, type VimMode } from "./vim-status";

export interface VimKeysDeps {
  settings: SettingsStore;
  /** The status bar's mode slot (layout.ts status.vim): hidden while the keys are off. */
  status: HTMLElement;
  /** The editor's described help (#editor-help): it names Insert mode's extra Esc while the keys are on. */
  help: HTMLElement;
  /** The page's polite announcer. */
  say(text: string): void;
  /** A notice: the chunk couldn't load (offline before its first use). */
  failed(message: string): void;
}

/** #editor-help's words while the Vim keys are on (workbench.ts writes the usual ones). */
export const vimHelp = (mac: boolean) =>
  `Vim keys are on. To move on, press Escape and then Tab in Normal mode (from Insert mode, Escape twice, then Tab), or press ${mac ? "Shift Option M" : "Control M"} so that Tab moves the focus.`;

export function mountVimKeys(deps: VimKeysDeps): { attach(manager: EditorManager): void } {
  const helpText = deps.help.textContent ?? "";
  const label = deps.status.querySelector<HTMLElement>("[data-vim-text]") ?? deps.status;
  const announcer = createModeAnnouncer(deps.say);
  let manager: EditorManager | null = null;
  let loading: Promise<typeof import("../editor/vim-mode")> | null = null;
  let keys: Extension | null = null;

  const show = (mode: VimMode | null) => {
    deps.status.hidden = mode === null;
    if (mode === null) delete deps.status.dataset.mode;
    else {
      deps.status.dataset.mode = mode;
      if (label.textContent !== VIM_MODE_TEXT[mode]) label.textContent = VIM_MODE_TEXT[mode];
    }
  };

  async function apply() {
    const on = vimKeysOn(deps.settings.get());
    deps.help.textContent = on ? vimHelp(isMac()) : helpText;
    if (!on) {
      manager?.setKeys([]);
      announcer.reset();
      show(null);
      return;
    }
    if (!manager) return; // applied when the editor arrives (attach)
    try {
      loading ??= import("../editor/vim-mode");
      const m = await loading;
      keys ??= m.vimKeys((mode) => {
        show(mode);
        announcer.report(mode);
      });
      // Settings may have changed while the chunk loaded.
      if (vimKeysOn(deps.settings.get())) {
        announcer.reset();
        manager.setKeys(keys);
      }
    } catch (e) {
      loading = null; // the next time the keys are turned on tries again
      deps.failed(`The Vim keys couldn't load: ${e instanceof Error ? e.message : String(e)}. Turn them on again once you are online.`);
    }
  }

  deps.settings.onChange((now, before) => {
    if (vimKeysOn(now) !== vimKeysOn(before)) void apply();
  });
  return {
    attach(m) {
      manager = m;
      if (vimKeysOn(deps.settings.get())) void apply();
    },
  };
}
