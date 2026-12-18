// The split editor's two panes (Developer profile; a chunk of its own, loaded by src/ui/split-view.ts
// the first time the editor is split). CodeMirror's split-view pattern
// (https://codemirror.net/examples/split/): two views, changes forwarded between them with an
// annotation that stops the echo, and one undo history.
//
// Here the editor (EditorManager.host) is always the pane with the focus: when the other pane gets
// it, the two swap roles (focusPane). The focused pane holds its file's own state, history included,
// so Run, Checks, Save as PDF, History, undo and the Vim keys all act on what the person is looking
// at, through the manager as before. The other pane shows a file (the same one or another) in a
// state of its own with no history: every change to that file, wherever it comes from, is forwarded
// to it with its diagnostics and run-step marks; anything changed in it (a drop) goes to the
// manager first, so autosave and sync see each edit once.
import { redo, undo } from "@codemirror/commands";
import { forEachDiagnostic, setDiagnostics, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { Annotation, EditorSelection, EditorState, Prec, Transaction, type StateCommand } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import type { EditorManager, FileId, PaneWatcher } from "./editor-manager";
import { fileConf, fileIdFacet, keysConf, prefsConf, readOnlyConf, VIEW_BASE } from "./extensions";
import type { EditorHost, HostFactory } from "./host";
import { runStep, setRunStep } from "./run-step";

/** On the transactions this module forwards, so they are never forwarded back. */
const forwarded = Annotation.define<boolean>();

export interface SplitHooks {
  /** The other pane's file closed: the split has nothing to show (the caller closes it). */
  lost(): void;
  /** The panes swapped roles (the focus moved to the other side). */
  moved?(): void;
}

function clampSelection(selection: EditorSelection, length: number): EditorSelection {
  return EditorSelection.create(
    selection.ranges.map((r) => EditorSelection.range(Math.min(r.anchor, length), Math.min(r.head, length))),
    selection.mainIndex,
  );
}

export class SplitPane implements PaneWatcher {
  /** [the manager's first view, the new one]: the left and right panes, in that order. */
  readonly hosts: readonly [EditorHost, EditorHost];
  /** Which of `hosts` is the editor now (the focused side). */
  editorIndex: 0 | 1 = 0;
  /** The file the other pane shows. */
  otherId: FileId | null;
  private readonly manager: EditorManager;
  private readonly hooks: SplitHooks;
  private closed = false;

  /** Splits the editor: the new pane shows the active file, and the first pane keeps the focus. */
  constructor(manager: EditorManager, factory: HostFactory, hooks: SplitHooks) {
    const id = manager.activeId;
    if (id === null) throw new Error("Nothing to split: no file is open");
    this.manager = manager;
    this.hooks = hooks;
    this.otherId = id;
    const first = manager.host;
    this.hosts = [first, manager.createHost(factory, this.paneState(id, first.state.selection))];
    manager.watch(this);
  }

  /** The pane that isn't the editor. */
  get otherHost(): EditorHost {
    return this.hosts[this.editorIndex === 0 ? 1 : 0];
  }

  /**
   * Makes pane `index` the editor, with the file it shows and where its cursor and scroll are; the
   * pane that was the editor goes on showing its file. False when it can't now (during an update).
   */
  focusPane(index: 0 | 1): boolean {
    if (this.closed) return false;
    if (index === this.editorIndex) return true;
    const id = this.otherId;
    const before = this.manager.activeId;
    if (id === null || before === null) return false;
    const was = this.editorIndex;
    this.editorIndex = index;
    this.otherId = before;
    const old = this.manager.swapHost(this.hosts[index], id, "pane");
    if (!old) {
      this.editorIndex = was;
      this.otherId = id;
      return false;
    }
    const scroll = old.scrollSnapshot();
    old.setState(this.paneState(before, old.state.selection));
    if (scroll) old.dispatch(old.state.update({ effects: scroll }));
    this.hooks.moved?.();
    return true;
  }

  /**
   * Ends the split: the editor's file (with its history, cursor and scroll) is shown in the first
   * pane, and the second view goes. Nothing typed is lost: every edit is already in the file's state.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.manager.watch(null);
    if (this.editorIndex === 1) this.manager.swapHost(this.hosts[0], this.manager.activeId, "file");
    this.editorIndex = 0;
    this.otherId = null;
    this.hosts[1].destroy();
  }

  // ------------------------------------------------------------------ PaneWatcher

  shows(id: FileId): boolean {
    return id === this.otherId;
  }

  changed(id: FileId, trs: readonly Transaction[]): void {
    if (id !== this.otherId) return;
    const host = this.otherHost;
    for (const tr of trs) {
      if (tr.annotation(forwarded)) continue;
      const effects = tr.effects.filter((e) => e.is(setDiagnosticsEffect) || e.is(setRunStep));
      if (tr.changes.empty && !effects.length) continue;
      const state = host.state;
      // Out of step (it never should be): start the pane again from the file's state.
      if (tr.changes.length !== state.doc.length) return this.rebuild();
      host.dispatch(state.update({ changes: tr.changes, effects, annotations: [forwarded.of(true), Transaction.addToHistory.of(false)] }));
    }
    this.reconcile();
  }

  reset(id: FileId, state: EditorState | null): void {
    if (id !== this.otherId || this.closed) return;
    if (state === null) this.hooks.lost();
    else this.rebuild();
  }

  configChanged(): void {
    this.reconcile();
  }

  /** The other pane's own transactions: an edit there (a drop) goes to the file's state first. */
  side(host: EditorHost, trs: readonly Transaction[], commit: () => void): void {
    commit();
    const id = this.otherId;
    if (host !== this.otherHost || id === null || this.closed) return;
    for (const tr of trs) {
      if (!tr.docChanged || tr.annotation(forwarded)) continue;
      const event = tr.annotation(Transaction.userEvent);
      this.manager.apply(id, { changes: tr.changes, annotations: [forwarded.of(true), ...(event ? [Transaction.userEvent.of(event)] : [])] });
    }
    if (this.manager.state(id)?.doc.length !== host.state.doc.length) this.rebuild();
  }

  // ------------------------------------------------------------------ internals

  /**
   * A state for the other pane showing file `id`: its text, diagnostics and run-step marks, the lock
   * and the preferences, at `selection`; no history (undo and redo act on the file's own state)
   * and no Vim keys (it gets them with the focus, as the editor).
   */
  private paneState(id: FileId, selection: EditorSelection): EditorState {
    const file = this.manager.state(id);
    if (!file) throw new Error(`${id} is not open`);
    const config = this.manager.paneConfig(id);
    const history = (cmd: StateCommand) => () => this.manager.command(id, cmd);
    const state = EditorState.create({
      doc: file.doc,
      selection: clampSelection(selection, file.doc.length),
      extensions: [
        Prec.highest(keymap.of([
          { key: "Mod-z", run: history(undo), preventDefault: true },
          { key: "Mod-y", mac: "Mod-Shift-z", run: history(redo), preventDefault: true },
          { linux: "Ctrl-Shift-z", run: history(redo), preventDefault: true },
        ])),
        VIEW_BASE,
        fileIdFacet.of(id),
        fileConf.of(fileConf.get(file) ?? []),
        readOnlyConf.of(config.readOnly),
        prefsConf.of(config.prefs),
        keysConf.of([]),
        runStep.init(() => file.field(runStep, false) ?? null),
      ],
    });
    const diagnostics: Diagnostic[] = [];
    forEachDiagnostic(file, (d, from, to) => diagnostics.push({ ...d, from, to }));
    return diagnostics.length ? state.update(setDiagnostics(state, diagnostics)).state : state;
  }

  private rebuild(): void {
    const id = this.otherId;
    if (id === null || this.closed) return;
    const host = this.otherHost;
    host.setState(this.paneState(id, host.state.selection));
  }

  /** The other pane's grammar, lock and preferences, as the file and the manager have them now. */
  private reconcile(): void {
    const id = this.otherId;
    const file = id === null ? null : this.manager.state(id);
    if (!file || id === null) return;
    const host = this.otherHost;
    const state = host.state;
    const config = this.manager.paneConfig(id);
    const effects = [];
    const grammar = fileConf.get(file);
    if (fileConf.get(state) !== grammar) effects.push(fileConf.reconfigure(grammar ?? []));
    if (readOnlyConf.get(state) !== config.readOnly) effects.push(readOnlyConf.reconfigure(config.readOnly));
    if (prefsConf.get(state) !== config.prefs) effects.push(prefsConf.reconfigure(config.prefs));
    if (effects.length) host.dispatch(state.update({ effects, annotations: forwarded.of(true) }));
  }
}
