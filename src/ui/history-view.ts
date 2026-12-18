// History (Developer profile, stage 1: read-only): a chunk of its own, loaded the first time it is
// opened from the palette, with @codemirror/merge 6.13.0 for the comparison. Three views in one
// dialog, one at a time, so it works the same on a phone (the whole screen there, as a code link's
// preview is): the branch's commits (newest first, 100 a page, Load more; or only those that
// changed the open file), a commit's changed files, and one file before and after.
//
// Everything GitHub sends is untrusted: messages, names, dates, file names and file text go in as
// text only (h() children and CodeMirror documents), each through shown(), so a hidden or
// text-direction character shows as a tag such as "[U+202E]" and can't reorder or hide anything.
// No avatar, no link to github.com, no patch text. The comparison panes are read-only editors with
// the same special-character highlighting as a code link's preview (code-preview.ts).
//
// Changed lines are not told by colour alone: the margin marks each removed line "-" and each
// added one "+", a sentence counts them, and the unified view (narrow screens) draws removed lines
// struck through. Side by side from 900 px wide; unified below.
//
// Stage 2, Restore: a commit's file comparison offers "Restore this version" (for a file the
// commit deleted, the version before). It asks first in a confirmation (Cancel has the focus), then
// writes through the editor and the normal save path as ONE edit that Undo takes back, in the
// writer tab only and never during a sync (src/sync/restore.ts, sync-gate.ts). Nothing is sent to
// GitHub: the next sync uploads it like typing. The result is said once, in the view's status line.
import { isolateHistory } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { getChunks, MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker, highlightSpecialChars, lineNumbers } from "@codemirror/view";
import type { RemoteMeta, WsPath } from "../core/types";
import { EXTRA_SPECIALS, READ_ONLY } from "../editor/extensions";
import { editorTheme, highlightStyle } from "../editor/highlight";
import { languageForPath, languageSupport, loadLanguage } from "../editor/language-support";
import { createSyncStore } from "../storage/sync-store";
import type { GitHubClient } from "../sync/github";
import type { CommitFile, CommitSummary, FileStatus } from "../sync/history-api";
import { openHistoryCache } from "../sync/history-cache";
import { createHistory, type Comparison, type Problem, type RestoreSource, type Side } from "../sync/history";
import type { AuthKind } from "../sync/repo-check";
import { applyRestore, planRestore, type RestorePlan, type RestoreWriter } from "../sync/restore";
import type { SyncGate } from "../sync/sync-gate";
import { confirmDialog, dialogShell, openModal } from "./dialogs";
import { h, isMac, plural, shown } from "./dom";
import type { SyncHost } from "./sync-entry";
import "../styles/history.css";

export interface HistoryViewDeps {
  host: SyncHost;
  client: GitHubClient | null;
  remote: RemoteMeta;
  auth: AuthKind;
  /** The sync controller's gate: a restore never runs while this tab syncs. */
  gate: SyncGate;
  /** The open file, if any: the "only this file" filter and "Compare with the last synced version". */
  path: WsPath | null;
  returnTo: HTMLElement | null;
}

const STATUS_WORD: Record<FileStatus, string> = {
  added: "Added",
  removed: "Deleted",
  modified: "Changed",
  renamed: "Renamed",
  copied: "Copied",
  changed: "Changed",
  unchanged: "Unchanged",
};

/** The side by side view needs room for two code panes; narrower screens get the unified one. */
const WIDE = "(min-width: 900px)";

const shortSha = (sha: string) => sha.slice(0, 7);
const titleOf = (message: string) => message.split("\n", 1)[0]!.trim() || "(no message)";

function when(iso: string | null): HTMLElement {
  if (!iso) return h("span", { class: "history-date" }, "no date");
  const date = new Date(iso);
  return h("time", { class: "history-date", datetime: iso }, date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
}

/** "Ada, 3 Mar 2026, 10:04, abc1234": a commit's facts, each its own element. */
function commitFacts(c: CommitSummary): HTMLElement {
  return h(
    "span",
    { class: "history-facts" },
    h("span", { class: "history-author" }, c.author ? shown(c.author) : "unknown author"),
    when(c.date),
    h("span", { class: "history-sha" }, h("span", { class: "visually-hidden" }, "commit "), shortSha(c.sha)),
  );
}

// ---------------------------------------------------------------- the comparison's margin marks

class Mark extends GutterMarker {
  constructor(readonly sign: "+" | "-") {
    super();
  }
  override eq(other: Mark) {
    return other.sign === this.sign;
  }
  override toDOM() {
    return h("span", { "data-sign": this.sign === "+" ? "added" : "removed" }, this.sign);
  }
}
const ADDED = new Mark("+");
const REMOVED = new Mark("-");

/**
 * "-" beside each line the version before lost and "+" beside each line the version after gained,
 * read from the merge package's chunks (side "a" is before, "b" or the unified view is after).
 */
const changeMarks: Extension = gutter({
  class: "history-marks",
  lineMarker(view, line) {
    const found = getChunks(view.state);
    if (!found) return null;
    const before = found.side === "a";
    for (const c of found.chunks) {
      const from = before ? c.fromA : c.fromB;
      const to = before ? c.toA : c.toB;
      if (line.from >= from && line.from < to) return before ? REMOVED : ADDED;
    }
    return null;
  },
  lineMarkerChange: () => true,
});

/** Lines added and removed, from the chunks. */
function countLines(chunks: readonly { fromA: number; toA: number; fromB: number; toB: number }[], a: EditorState["doc"], b: EditorState["doc"]) {
  let added = 0;
  let removed = 0;
  const lines = (doc: EditorState["doc"], from: number, to: number) => (to > from ? doc.lineAt(Math.min(to - 1, doc.length)).number - doc.lineAt(from).number + 1 : 0);
  for (const c of chunks) {
    removed += lines(a, c.fromA, c.toA);
    added += lines(b, c.fromB, c.toB);
  }
  return { added, removed };
}

/** The app's colours for the merge package's bands (its own are fixed reds and greens). */
const diffTheme = EditorView.theme({
  "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "var(--history-removed)" },
  "&.cm-merge-b .cm-changedLine, .cm-insertedLine": { backgroundColor: "var(--history-added)" },
  // The changed words: underlined, as the package does, so the code's own colours keep their contrast
  // (a second tint behind them fell to 4.0:1 for numbers in the light theme).
  "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText": { background: "linear-gradient(var(--danger), var(--danger)) bottom / 100% 2px no-repeat" },
  "&.cm-merge-b .cm-changedText, .cm-insertedLine .cm-changedText": { background: "linear-gradient(var(--success), var(--success)) bottom / 100% 2px no-repeat" },
  ".cm-changeGutter": { display: "none" },
  ".history-marks .cm-gutterElement": { minWidth: "2ch", padding: "0 4px", fontFamily: "var(--font-code)", fontWeight: "600", textAlign: "center" },
  "[data-sign=removed]": { color: "var(--danger)" },
  "[data-sign=added]": { color: "var(--success)" },
});

function paneExtensions(label: string, language: Extension): Extension[] {
  return [
    lineNumbers(),
    changeMarks,
    highlightSpecialChars({ addSpecialChars: EXTRA_SPECIALS }),
    EditorState.tabSize.of(4),
    READ_ONLY,
    EditorView.editable.of(false),
    syntaxHighlighting(highlightStyle),
    editorTheme,
    diffTheme,
    language,
    // tabindex: each pane is a keyboard stop, so its code can be scrolled and read by keyboard.
    EditorView.contentAttributes.of({ "aria-label": label, tabindex: "0", autocapitalize: "off", autocorrect: "off", spellcheck: "false" }),
  ];
}

/** A version's text as History shows it: every hidden or direction character tagged. */
const sideText = (side: Side) => (side.kind === "text" ? shown(side.text) : "");

// ---------------------------------------------------------------- Restore (stage 2)

/** This computer's files as stored, read only (canWrite false: the snapshot stores nothing). */
const storedFiles = (host: SyncHost) => createSyncStore(host.db, host.ws, { canWrite: () => false }).snapshot();

/**
 * The workspace as Restore writes it: an existing file through the editor, as one transaction kept
 * apart in the undo history (isolateHistory "full": one Undo takes it all back) and saved by the
 * editor's own autosave path; a file that isn't here through the store's createFile, then opened.
 */
function workspaceWriter(host: SyncHost): RestoreWriter {
  return {
    canWrite: () => host.tab.canWrite(),
    flush: () => host.flushSaves(),
    async current(path) {
      const f = (await storedFiles(host)).local.get(path);
      return !f ? "absent" : f.opaque ? "opaque" : f.sha;
    },
    async replace(path, text) {
      await host.openFile(path);
      const editors = host.editors();
      const id = editors.idForPath(path);
      if (id === null) throw new Error("it couldn't be opened in the editor, so nothing was written");
      if (editors.isReadOnly(id)) throw new Error("the editor can't be changed right now (a program may be running), so nothing was written");
      if (editors.isDirty(id)) throw new Error("it has typing that isn't saved yet, so nothing was written");
      editors.apply(id, (state) => ({
        changes: { from: 0, to: state.doc.length, insert: text },
        annotations: [isolateHistory.of("full"), Transaction.userEvent.of("restore")],
      }));
      await host.flushSaves();
    },
    async create(path, text, eol, bom) {
      await host.store.createFile(host.ws, path, text, { eol, bom });
      await host.reload([path]);
      await host.openFile(path);
    },
  };
}

const undoKey = () => (isMac() ? "Cmd+Z" : "Ctrl+Z");

/** "commit abc1234 ("Fix the loop", 3 Mar 2026, 10:04)": the title capped, every part shown() as text. */
function commitWords(c: CommitSummary): string {
  const title = shown(titleOf(c.message));
  const short = title.length > 80 ? `${title.slice(0, 80)}...` : title;
  const date = c.date ? new Date(c.date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "no date";
  return `commit ${shortSha(c.sha)} ("${short}", ${date})`;
}

/** The confirmation's sentences for a plan that writes (replace or create). */
function confirmWords(plan: Extract<RestorePlan, { kind: "replace" | "create" }>): string[] {
  const { source } = plan;
  const name = shown(source.path);
  const version = source.which === "before" ? `the version it had just before ${commitWords(source.commit)} deleted it` : `the version from ${commitWords(source.commit)}`;
  const lines: string[] = [];
  if (plan.kind === "replace") {
    lines.push(`${name} on this computer will be replaced with ${version}.`);
    lines.push(
      plan.unsynced
        ? `${name} has changes on this computer that aren't synced yet. They are replaced too, and only Undo in the editor (${undoKey()}) brings them back.`
        : `Undo in the editor (${undoKey()}) brings back what is there now, and so does History: it is the version last synced.`,
    );
  } else {
    lines.push(`${name} isn't on this computer now (it was deleted, renamed or moved since), so restoring creates it again at ${name}, with ${version}.`);
    lines.push(`To undo this, delete ${name} again.`);
  }
  lines.push("Nothing is sent to GitHub now: the next sync uploads the restored file in its commit, like any edit.");
  if (plan.workflow) lines.push("GitHub needs the Workflows permission to change files in .github/workflows/, which ExecFlow doesn't ask for, so the sync keeps this change on this computer only.");
  if (source.hidden > 0) lines.push(`This version holds ${plural(source.hidden, "invisible character")}, kept as they are; the editor marks each one.`);
  return lines;
}

/** Why a version can't be restored, as one sentence. */
function sideWords(side: Exclude<Side, { kind: "text" }>): string {
  if (side.kind === "unavailable") return side.problem.message;
  if (side.kind === "absent") return "This version can't be restored: there is no such file in it.";
  return `This version can't be restored: ${shown(side.reason)}.`;
}

// ---------------------------------------------------------------- the dialog

export function openHistory(deps: HistoryViewDeps): void {
  const { remote, host } = deps;
  const cache = openHistoryCache(remote);
  const history = createHistory({
    client: deps.client,
    remote,
    auth: deps.auth,
    cache,
    online: () => navigator.onLine,
    local: {
      async snapshot() {
        // What was typed a moment ago is compared too; a save that fails leaves the stored text.
        await host.flushSaves().catch(() => {});
        return storedFiles(host);
      },
      readText: (p) => host.store.readFile(host.ws, p),
    },
  });

  const { dialog, body } = dialogShell("history", "History", { wide: true });
  dialog.classList.add("history");
  dialog.dataset.view = "list";
  dialog.dataset.state = "loading";
  const views = { list: h("section", { class: "history-view", "aria-labelledby": "history-title" }), commit: h("section", { class: "history-view", hidden: true }), diff: h("section", { class: "history-view", hidden: true }) };
  body.append(views.list, views.commit, views.diff);

  let merge: MergeView | EditorView | null = null;
  const dropMerge = () => {
    merge?.destroy();
    merge = null;
  };
  /** Each load gets a number: an answer for a view that was left meanwhile is dropped. */
  let turn = 0;

  function show(view: keyof typeof views, focus?: HTMLElement | null) {
    for (const [name, el] of Object.entries(views)) el.hidden = name !== view;
    dialog.dataset.view = view;
    if (view !== "diff") dropMerge();
    focus?.focus();
  }

  /** A problem's sentence, with Try again when asking again could help. */
  function problemLine(p: Problem, retry: (() => void) | null, id?: string): HTMLElement {
    const line = h("p", { class: "history-problem", role: "status", "data-kind": p.kind, ...(id ? { id } : {}) }, p.message);
    if (retry && p.kind !== "no-token") {
      const again = h("button", { type: "button", class: "text-btn" }, "Try again");
      again.addEventListener("click", retry);
      line.append(" ", again);
    }
    return line;
  }

  // ---------------------------------------------------------------- the commit list
  const where = h("p", { class: "history-where" }, `${shown(remote.owner)}/${shown(remote.repo)}, branch ${shown(remote.branch)}`);
  const listNote = h("div", { class: "history-note" });
  const list = h("ul", { class: "history-list", id: "history-commits", "aria-label": "Commits, newest first" });
  const empty = h("p", { class: "panel-empty", hidden: true }, "No commits to show.");
  const more = h("button", { type: "button", class: "btn", id: "history-more", hidden: true }, "Load more");
  let only: HTMLInputElement | null = null;
  const tools = h("div", { class: "history-tools" });
  if (deps.path) {
    const name = shown(deps.path);
    only = h("input", { type: "checkbox", id: "history-only-file" });
    const compare = h("button", { type: "button", class: "btn", id: "history-compare-synced" }, `Compare ${name} with the last synced version`);
    compare.addEventListener("click", () => void openSyncedComparison(compare));
    tools.append(h("label", { class: "history-only", for: "history-only-file" }, only, ` Only commits that changed ${name}`), compare);
    only.addEventListener("change", () => void loadList(1));
  }
  views.list.append(where, tools, listNote, list, empty, more);

  let page = 1;
  let shownCommits: CommitSummary[] = [];

  function commitRow(c: CommitSummary): HTMLLIElement {
    const button = h("button", { type: "button", class: "history-row", "data-sha": c.sha }, h("span", { class: "history-row-title" }, shown(titleOf(c.message))), commitFacts(c));
    button.addEventListener("click", () => void openCommit(c, button));
    return h("li", null, button);
  }

  async function loadList(next: number) {
    const mine = ++turn;
    dialog.dataset.state = "loading";
    more.disabled = true;
    const path = only?.checked ? deps.path : null;
    const result = await history.list(path, next);
    if (mine !== turn) return;
    listNote.replaceChildren();
    more.disabled = false;
    if (!result.ok) {
      listNote.append(problemLine(result.problem, () => void loadList(next)));
      if (next === 1) {
        list.replaceChildren();
        shownCommits = [];
        empty.hidden = true;
        more.hidden = true;
      }
      dialog.dataset.state = "ready";
      return;
    }
    if (result.note) listNote.append(problemLine(result.note, result.note.kind === "offline" ? null : () => void loadList(next)));
    page = next;
    const firstNew = next === 1 ? 0 : shownCommits.length;
    shownCommits = next === 1 ? result.commits : [...shownCommits, ...result.commits];
    if (next === 1) list.replaceChildren(...result.commits.map(commitRow));
    else list.append(...result.commits.map(commitRow));
    list.dataset.count = String(shownCommits.length);
    empty.hidden = shownCommits.length > 0;
    empty.textContent = path ? `No commits on this branch changed ${shown(path)}.` : "No commits to show.";
    more.hidden = !result.next;
    dialog.dataset.state = "ready";
    // Load more: the first new commit takes the focus (the button may be gone).
    if (next > 1) list.children[firstNew]?.querySelector("button")?.focus();
  }
  more.addEventListener("click", () => void loadList(page + 1));

  // ---------------------------------------------------------------- one commit
  let commitOpener: HTMLElement | null = null;

  async function openCommit(c: CommitSummary, opener: HTMLElement | null, loadMore = false) {
    const mine = ++turn;
    if (opener) commitOpener = opener;
    const shownBefore = loadMore ? views.commit.querySelectorAll("#history-files > li").length : 0;
    dialog.dataset.state = "loading";
    const back = h("button", { type: "button", class: "text-btn history-back", id: "history-back-list" }, "Back to the commits");
    back.addEventListener("click", () => {
      ++turn;
      dialog.dataset.state = "ready";
      show("list", commitOpener?.isConnected ? commitOpener : list.querySelector("button"));
    });
    const title = h("h3", { class: "history-heading", id: "history-commit-title", tabindex: "-1" }, shown(titleOf(c.message)));
    const rest = c.message.split("\n").slice(1).join("\n").trim();
    views.commit.replaceChildren(back, title, h("p", { class: "history-meta" }, commitFacts(c)), rest ? h("pre", { class: "history-message" }, shown(rest)) : "", h("p", { class: "history-loading" }, "Reading what this commit changed..."));
    if (!loadMore) show("commit", title);
    const result = await history.files(c, loadMore);
    if (mine !== turn) return;
    views.commit.querySelector(".history-loading")?.remove();
    if (!result.ok) {
      views.commit.append(problemLine(result.problem, () => void openCommit(c, null)));
      dialog.dataset.state = "ready";
      return;
    }
    if (result.note) views.commit.append(problemLine(result.note, null));
    const files = h("ul", { class: "history-list history-files", id: "history-files", "aria-label": `Files this commit changed: ${result.files.length}`, "data-count": result.files.length });
    for (const f of result.files) files.append(fileRow(result.commit, f));
    views.commit.append(files);
    if (result.files.length === 0) views.commit.append(h("p", { class: "panel-empty" }, "This commit changed no files."));
    if (result.next) {
      const moreFiles = h("button", { type: "button", class: "btn", id: "history-more-files" }, "Load more files");
      moreFiles.addEventListener("click", () => void openCommit(c, null, true));
      views.commit.append(moreFiles);
    }
    // Load more files: the first new file takes the focus (the button was rebuilt).
    if (loadMore) (files.children[shownBefore]?.querySelector<HTMLElement>("button") ?? title).focus();
    dialog.dataset.state = "ready";
  }

  function fileRow(c: CommitSummary, f: CommitFile): HTMLLIElement {
    const counts = `${plural(f.additions, "line")} added, ${f.deletions} removed`;
    const parts = [
      h("span", { class: "history-status", "data-status": f.status }, STATUS_WORD[f.status]),
      h("span", { class: "history-path" }, shown(f.path), f.previousPath ? h("span", { class: "history-was" }, ` (was ${shown(f.previousPath)})`) : ""),
      h("span", { class: "history-counts" }, counts),
    ];
    if (!f.clean) return h("li", null, h("div", { class: "history-row static", "data-path": f.path }, ...parts, h("span", { class: "history-counts" }, "Its name can't be shown here as a file.")));
    const button = h("button", { type: "button", class: "history-row history-file", "data-path": f.path }, ...parts);
    button.addEventListener("click", () => void openDiff({ kind: "commit", commit: c, file: f }, button));
    return h("li", null, button);
  }

  // ---------------------------------------------------------------- one file, before and after
  type DiffTarget = { kind: "commit"; commit: CommitSummary; file: CommitFile } | { kind: "synced"; path: string };
  let diffOpener: HTMLElement | null = null;

  async function openSyncedComparison(opener: HTMLElement) {
    if (!deps.path) return;
    await openDiff({ kind: "synced", path: deps.path }, opener);
  }

  async function openDiff(target: DiffTarget, opener: HTMLElement | null) {
    const mine = ++turn;
    if (opener) diffOpener = opener;
    dialog.dataset.state = "loading";
    dropMerge();
    const path = target.kind === "commit" ? target.file.path : target.path;
    const backTo = target.kind === "commit" ? "commit" : "list";
    const back = h("button", { type: "button", class: "text-btn history-back", id: "history-back-diff" }, target.kind === "commit" ? "Back to the files" : "Back to the commits");
    back.addEventListener("click", () => {
      ++turn;
      dialog.dataset.state = "ready";
      show(backTo, diffOpener?.isConnected ? diffOpener : null);
    });
    const title = h("h3", { class: "history-heading", id: "history-diff-title", tabindex: "-1" }, shown(path));
    const sides =
      target.kind === "commit"
        ? `Before: ${target.commit.parents[0] ? `commit ${shortSha(target.commit.parents[0])}` : "nothing (the first commit)"}. After: commit ${shortSha(target.commit.sha)}.`
        : `Before: as last synced with ${shown(remote.branch)}. After: as it is on this computer now.`;
    const summary = h("p", { class: "history-summary", id: "history-diff-summary" }, "Reading both versions...");
    const restoreBox = h("div", { class: "history-restore", id: "history-restore", hidden: true });
    const pane = h("div", { class: "history-diff", id: "history-diff", "data-diff": "none" });
    views.diff.replaceChildren(back, title, h("p", { class: "history-meta" }, sides), summary, restoreBox, pane);
    show("diff", title);

    const cmp: Comparison = target.kind === "commit" ? await history.compareInCommit(target.commit, target.file) : await history.compareWithSynced(target.path);
    if (mine !== turn) return;
    if (target.kind === "commit") offerRestore(restoreBox, target.commit, target.file, target.file.status === "removed" ? cmp.before : cmp.after);
    const retry = () => void openDiff(target, null);
    const reasons: HTMLElement[] = [];
    for (const [word, side] of [["before", cmp.before], ["after", cmp.after]] as const) {
      if (side.kind === "refused") reasons.push(h("p", { class: "history-problem", "data-kind": "refused" }, `The version ${word} can't be compared here: ${shown(side.reason)}.`));
      if (side.kind === "unavailable") reasons.push(problemLine(side.problem, retry));
    }
    if (reasons.length) {
      summary.textContent = "These versions can't be shown side by side.";
      pane.replaceWith(h("div", { class: "history-diff", id: "history-diff", "data-diff": "none" }, ...reasons));
      dialog.dataset.state = "ready";
      return;
    }
    if (cmp.same) {
      summary.textContent = "No changes: the file is exactly as last synced.";
      dialog.dataset.state = "ready";
      return;
    }
    const id = languageForPath(path);
    await loadLanguage(id).catch(() => {}); // plain text if the grammar can't load (offline)
    if (mine !== turn) return;
    const lang = languageSupport(id);
    const before = sideText(cmp.before);
    const after = sideText(cmp.after);
    const name = shown(path);
    const notes: string[] = [];
    if (cmp.before.kind === "absent") notes.push(target.kind === "commit" ? "The file didn't exist before this commit." : "The file wasn't synced yet.");
    if (cmp.after.kind === "absent") notes.push(target.kind === "commit" ? "This commit deleted the file." : "The file isn't on this computer any more.");
    const diffConfig = { scanLimit: 500, timeout: 500 };
    let counted: { added: number; removed: number };
    if (matchMedia(WIDE).matches) {
      const view = new MergeView({
        a: { doc: before, extensions: paneExtensions(`${name}, before (read-only)`, lang) },
        b: { doc: after, extensions: paneExtensions(`${name}, after (read-only)`, lang) },
        parent: pane,
        highlightChanges: true,
        gutter: false,
        diffConfig,
      });
      merge = view;
      pane.dataset.diff = "side-by-side";
      counted = countLines(view.chunks, view.a.state.doc, view.b.state.doc);
    } else {
      const view = new EditorView({
        doc: after,
        extensions: [...paneExtensions(`${name}: the version after, with the lines removed from before shown struck through (read-only)`, lang), unifiedMergeView({ original: before, mergeControls: false, gutter: false, highlightChanges: true, syntaxHighlightDeletions: true, diffConfig })],
        parent: pane,
      });
      merge = view;
      pane.dataset.diff = "unified";
      const found = getChunks(view.state);
      counted = countLines(found?.chunks ?? [], EditorState.create({ doc: before }).doc, view.state.doc);
    }
    pane.dataset.added = String(counted.added);
    pane.dataset.removed = String(counted.removed);
    const key = pane.dataset.diff === "unified" ? "Removed lines are struck through, and + in the margin marks an added one." : "In the margin, - marks a removed line and + an added one.";
    const counts = counted.added + counted.removed === 0 ? "No lines changed (only line endings or nothing at all)." : `${plural(counted.added, "line")} added, ${plural(counted.removed, "line")} removed. ${key}`;
    summary.textContent = [...notes, counts].join(" ");
    dialog.dataset.state = "ready";
  }

  // ---------------------------------------------------------------- Restore (stage 2)
  const writer = workspaceWriter(host);

  /**
   * Below a commit's comparison: "Restore this version" with what it does, or why it can't be
   * (data-restore names which, for tests). `version` is the side Restore would write.
   */
  function offerRestore(box: HTMLElement, commit: CommitSummary, file: CommitFile, version: Side) {
    box.hidden = false;
    const name = shown(file.path);
    const note = (kind: string, text: string) => {
      box.dataset.restore = kind;
      box.replaceChildren(h("p", { class: "history-problem", "data-kind": kind }, text));
    };
    if (!file.clean) return note("refused", "This version can't be restored: its name isn't one a workspace can hold.");
    if (version.kind === "absent") return note("refused", sideWords(version));
    if (version.kind === "refused") return note("refused", sideWords(version));
    if (version.kind === "unavailable") return note("unavailable", "This version isn't on this computer, so it can be restored only once it has been read.");
    if (!host.tab.canWrite()) return note("read-only", "This tab is read-only (another tab is editing this workspace), so files are restored from that tab.");
    const deleted = file.status === "removed";
    const what = h("p", { class: "history-restore-what", id: "history-restore-what" }, deleted ? `Puts ${name} back as it was just before this commit deleted it.` : `Puts ${name} back as it is in this commit.`);
    const button = h("button", { type: "button", class: "btn", id: "history-restore-button", "aria-describedby": "history-restore-what" }, deleted ? "Restore the version before this commit" : "Restore this version");
    const status = h("p", { class: "history-restore-status", id: "history-restore-status", role: "status" });
    button.addEventListener("click", () => {
      // WebKit doesn't focus a button on click: the confirmation gives the focus back to what had it.
      button.focus();
      void restore(box, commit, file, status);
    });
    box.dataset.restore = "offered";
    box.replaceChildren(h("div", { class: "history-restore-row" }, button, what), status);
  }

  /** Asks, then restores; the outcome is said once in `status` (data-result names it, for tests). */
  async function restore(box: HTMLElement, commit: CommitSummary, file: CommitFile, status: HTMLElement) {
    if (box.dataset.busy) return;
    box.dataset.busy = "true";
    const name = shown(file.path);
    status.textContent = "";
    delete status.dataset.result;
    const say = (result: string, text: string) => {
      status.dataset.result = result;
      status.textContent = text;
      delete box.dataset.busy;
    };
    const got = await history.restoreSource(commit, file);
    if (!got.ok) return say("refused", sideWords(got.side));
    try {
      await host.flushSaves();
    } catch (e) {
      return say("refused", `${name} wasn't restored: ${e instanceof Error ? e.message : "a file couldn't be saved first."}`);
    }
    const plan = await planRestore(got.source, await storedFiles(host), (p) => host.store.readFile(host.ws, p));
    if (plan.kind === "same") {
      const why = plan.lineEndingsOnly ? " (only its line endings differ, which a restore here doesn't change)" : "";
      return say("same", `${name} on this computer already has this version's text${why}, so nothing changed.`);
    }
    if (plan.kind === "refused") return say("refused", `${name} wasn't restored: ${shown(plan.reason)}.`);
    const yes = await confirmDialog({ title: `Restore ${name}?`, body: confirmWords(plan), confirm: "Restore", danger: true });
    if (!yes) {
      // Cancelled: nothing changed and nothing is said (the focus is back on the button).
      status.dataset.result = "cancelled";
      delete box.dataset.busy;
      return;
    }
    const outcome = await applyRestore(plan, writer, deps.gate);
    if (!outcome.ok) return say("refused", `${name} wasn't restored: ${shown(outcome.reason)}.`);
    const from = restoredFrom(got.source);
    const workflow = plan.workflow ? " The sync keeps it on this computer only (it is a GitHub workflow file)." : "";
    say(
      outcome.kind,
      outcome.kind === "replaced"
        ? `Restored ${name} to ${from}. Undo in the editor (${undoKey()}) brings back what was there; the next sync uploads it.${workflow}`
        : `${name} is back, with ${from}. The next sync uploads it.${workflow}`,
    );
  }

  const restoredFrom = (s: RestoreSource) => (s.which === "before" ? `the version before commit ${shortSha(s.commit.sha)}` : `the version from commit ${shortSha(s.commit.sha)}`);

  dialog.addEventListener(
    "close",
    () => {
      ++turn;
      dropMerge();
      cache.close();
      dialog.remove();
    },
    { once: true },
  );
  openModal(dialog, null, deps.returnTo);
  // The focus starts on the first control: the filter, else the list once it is there.
  (only ?? dialog.querySelector<HTMLElement>(".dialog-head button"))?.focus();
  void loadList(1);
}
