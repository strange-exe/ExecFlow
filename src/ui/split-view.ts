// The split editor (Developer profile; a lazy chunk the workbench loads the first time "Split editor"
// is chosen, so a Learner never fetches it): two panes side by side in #editor-host, each a labelled
// region naming its file, with a divider between them (a role="separator" from splitter.ts: arrows,
// Home, End, Enter and dragging; the ratio is kept for the tab's session).
//
// The pane with the focus is the editor (split-pane.ts): its head says "Editing" in words, and the
// workbench's "open file" (Run, Checks, Save as PDF, History, the tabs) is its file. A pointer press
// or the focus arriving in the other pane moves the editor there before CodeMirror handles the press.
import "../styles/split-editor.css";
import type { EditorManager, FileId } from "../editor/editor-manager";
import type { EditorHost } from "../editor/host";
import { viewHost } from "../editor/host";
import { SplitPane } from "../editor/split-pane";
import { h } from "./dom";
import { paneBounds, PANE_MIN, splitColumns } from "./split-size";

export { splitBlocked } from "./split-size";
import { createSplitter } from "./splitter";

export interface SplitDeps {
  /** #editor-host: the first pane's view is in it now. */
  host: HTMLElement;
  manager: EditorManager;
  /** A file's name for its pane's head. */
  nameOf(id: FileId): string;
  isDirty(id: FileId): boolean;
  /** The id of the editor's description (#editor-help), given to the new view as to the first. */
  describedBy: string;
  /** The other pane's file closed, or the area got too narrow for two panes: the caller closes the split. */
  lost(why: "closed" | "narrow"): void;
  /** The focus moved to the other side (the editor's file may have changed). */
  moved(): void;
}

export interface SplitView {
  /** Moves the editor (and the keyboard focus) to the other pane. */
  focusOther(): void;
  /** Redraws the panes' heads (a rename, an unsaved change, the editor moved). */
  refresh(): void;
  /** Ends the split; the editor's file stays, in the single pane. */
  close(): void;
  readonly split: SplitPane;
}

const SIDES = ["Left", "Right"] as const;

export function openSplitView(deps: SplitDeps): SplitView {
  const { host, manager } = deps;
  const first = manager.view;
  if (!first) throw new Error("The split editor needs the editor's view");

  const panes = SIDES.map((side, i) => {
    const name = h("span", { class: "split-pane-name" });
    const state = h("span", { class: "split-pane-state" }, "Editing");
    const dirty = h("span", { class: "split-pane-dirty" }, "Unsaved");
    const body = h("div", { class: "split-pane-body" });
    const element = h("section", { class: "split-pane", id: `editor-pane-${i + 1}`, "data-side": side.toLowerCase() }, h("div", { class: "split-pane-head" }, name, dirty, state), body);
    return { side, element, name, state, dirty, body };
  });
  panes[0].body.append(first.dom);
  const width = () => host.clientWidth;
  const divider = createSplitter({
    orientation: "vertical",
    label: "Resize the editor panes",
    controls: "editor-pane-1",
    min: () => paneBounds(width()).min,
    max: () => paneBounds(width()).max,
    initial: 50,
    step: 2,
    unit: "percent",
    key: "splitEditor",
    session: true,
    fromPointer: (e) => {
      const r = host.getBoundingClientRect();
      return ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
    },
    apply: (v) => {
      host.style.gridTemplateColumns = splitColumns(v);
    },
  });
  host.dataset.split = "on";
  host.replaceChildren(panes[0].element, divider.element, panes[1].element);

  const split = new SplitPane(manager, viewHost(panes[1].body), {
    lost: () => deps.lost("closed"),
    moved: () => {
      refresh();
      deps.moved();
    },
  });
  const views = split.hosts.map((x: EditorHost) => x.view);
  views[1]?.contentDOM.setAttribute("aria-describedby", deps.describedBy);
  for (const v of views) v?.requestMeasure();

  // The press or the focus arrives in the other pane: it becomes the editor before CodeMirror reads
  // the press, so the click's cursor lands in the file's own state.
  const claim = (i: 0 | 1) => {
    if (split.editorIndex !== i) split.focusPane(i);
  };
  panes.forEach((p, i) => {
    p.element.addEventListener("pointerdown", () => claim(i as 0 | 1), { capture: true });
    p.element.addEventListener("focusin", () => claim(i as 0 | 1));
    // The head isn't focusable: a press on it puts the caret in its pane's code.
    p.element.firstElementChild?.addEventListener("click", () => manager.host.focus());
  });

  const resize = new ResizeObserver(() => {
    if (width() < 2 * PANE_MIN) return deps.lost("narrow");
    divider.refresh();
  });
  resize.observe(host);
  divider.refresh();

  function refresh() {
    const ids = [split.editorIndex === 0 ? manager.activeId : split.otherId, split.editorIndex === 1 ? manager.activeId : split.otherId];
    panes.forEach((p, i) => {
      const id = ids[i];
      const editing = split.editorIndex === i;
      const name = id === null ? "No file" : deps.nameOf(id);
      const dirty = id !== null && deps.isDirty(id);
      if (p.name.textContent !== name) p.name.textContent = name;
      p.name.title = name;
      p.dirty.hidden = !dirty;
      p.state.hidden = !editing;
      p.element.dataset.editing = String(editing);
      p.element.setAttribute("aria-label", `${p.side} pane: ${name}${dirty ? ", unsaved" : ""}${editing ? ", editing" : ""}`);
    });
  }
  refresh();

  let closed = false;
  return {
    split,
    focusOther() {
      split.focusPane(split.editorIndex === 0 ? 1 : 0);
      manager.host.focus();
    },
    refresh,
    close() {
      if (closed) return;
      closed = true;
      resize.disconnect();
      const hadFocus = host.contains(document.activeElement);
      split.close();
      host.replaceChildren(first.dom);
      host.style.removeProperty("grid-template-columns");
      delete host.dataset.split;
      first.requestMeasure();
      if (hadFocus) manager.host.focus();
    },
  };
}
