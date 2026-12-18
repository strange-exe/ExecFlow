// The workbench controller: wires storage (one writer tab per workspace), the editor, the file
// tree, tabs, runs, the Output and Problems panels, settings and the keyboard. DOM is built by
// layout.ts and the component modules; this file decides what happens.
import type { EditorState } from "@codemirror/state";
import { detectLanguage, isHeader, LANGUAGES, type LanguageId } from "../core/languages";
import { conflictName, foldKey, isInside, joinPath, nameOf, parentOf } from "../core/paths";
import type { EntryMeta, RunInput, RunPhase, RunResult, RunStatus, ToolDiagnostic, WorkspaceFile, WsPath } from "../core/types";
import type { EditorManager, FileId, Problem } from "../editor/editor-manager";
import { languageForPath, loadLanguage } from "../editor/language-support";
import { toLineCol } from "../editor/positions";
import { deleteAllLocalData, isClosedError, isVersionError, openWorkspaceDb, StorageError, type UiState, type WorkspaceDb, type WorkspaceRecord } from "../storage/db";
import { createTabCoordinator, relayChanges, type ReadOnlyReason, type TabCoordinator } from "../storage/tabs";
import { createWorkspaceStore, type WorkspaceStore } from "../storage/workspace";
import { attachCodeMenu } from "./code-menu";
import type { AddRefusal } from "./code-link-dialog";
import { confirmDialog } from "./dialogs";
import { ariaMod, h, isMac, isTyping, listNames, plural, shown } from "./dom";
import { noEditor, type Editors } from "./editors";
import { emptyWorkspace, noFileOpen, openingFile } from "./empty-state";
import { icon } from "./icons";
import { allThemes, chosenTheme } from "../theme/themes";
import { MOVE_PATH, moveRole } from "../core/move-protocol";
import { downloadPicked, exportZip, pickFiles, workspaceZip } from "./import-export";
import { describeImport, showRefusals } from "./import-notice";
import { createLayout, NARROW } from "./layout";
import { closeMenus, menuButton, openMenu, type MenuItem } from "./menu";
import { createAnnouncer, createNotice } from "./notice";
import type { PaletteApi } from "./palette-model";
import { FAILED, OutputView, statusWord, type LiftedError } from "./output";
import { countProblems, describeCounts, ProblemsView, type RenderHelp } from "./problems";
import { Runtimes, runtimeOf, type RuntimeKind } from "./run";
import { dropStash, readStash, textHash, writeStash } from "./recover";
import { callSiteMarks, diagnosticLine } from "./run-diagnostics";
import { leftOutWords, mainToOffer, phaseLabel } from "./run-words";
import { buildOptions, createSettingsStore, developerTools, runLimits, vimKeysOn } from "./settings";
import { mountVimKeys } from "./vim-keys";
import { whatsNew } from "../about/whats-new";
import { paletteKey } from "./palette-keys";
import { createSnippetCapture } from "./snippet-image";
import { mountSync, type SyncHooks } from "./sync-entry";
import { SaveFailed } from "./sync-saves";
import { TabStrip } from "./tabs";
import type { CodeLinkDeps } from "./code-link-dialog";
import { onLinkFragment, type LinkFragment } from "./link-fragment";
import type { ChartHost, FlowchartView } from "./flowchart-view";
import type { ChecksHost, ChecksView, LastRun } from "./checks-view";
import type { ConsoleHost, ConsoleView } from "./console-view";
import type { SplitView } from "./split-view";
import { splitBlocked } from "./split-size";
import { casesPathFor, MAX_CASE_TEXT } from "../core/cases-path";
import { noteRun } from "../flowchart/last-run";
import type { RunRecord } from "./print-run";
import { createRunStepper } from "./run-stepper";
import { FileTree } from "./tree";
import { starterText, type TreeNode } from "./tree-model";

const WORKSPACE_NAME = "Workspace";
const AUTOSAVE_MS = 400;
const CHECK_MS = 500;
const STDIN_KEY = "codeeditor:stdin";

interface OpenFile {
  id: FileId;
  path: WsPath;
}

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong.");

function announcement(r: RunResult, summary: string, path: WsPath, timeLimitS: number): string {
  switch (r.status) {
    case "ok":
      return `Finished: ${nameOf(path)} exited with code 0.`;
    case "error":
      return `${statusWord(r)}${summary ? `: ${summary}` : ""}.`;
    case "build-failed":
      return `Build failed${summary ? `: ${summary}` : ""}.`;
    case "timeout":
      return `Stopped: still running after the ${timeLimitS} second limit.`;
    case "output-limit":
      return "Stopped: the program printed more than the output limit.";
    case "stopped":
      return "Stopped.";
    case "crashed":
      // The message is its own plain sentence ("The program ran out of stack memory: ..."), B13.
      return `Crashed.${r.message ? ` ${r.message}` : ""}`;
    case "unavailable":
      return `Couldn't run${r.message ? `: ${r.message}` : "."}`;
  }
}

export async function startWorkbench(root: HTMLElement): Promise<void> {
  const L = createLayout(root);
  // A notice's button that had focus goes away with it: focus moves to the code (or Run, or, with
  // nothing open and so no Run, the Shortcuts button beside the notice).
  const isShown = (el: HTMLElement) => el.getClientRects().length > 0;
  const notice = createNotice({
    // The editor's own code (with the split editor, the pane that is the editor).
    returnFocus: () => (manager && editors.activeId ? manager.view?.contentDOM : null) ?? (isShown(L.runButton) ? L.runButton : L.status.shortcuts),
  });
  L.noticeHost.append(notice.element);
  const announcer = createAnnouncer();
  root.append(announcer.element);
  const settings = createSettingsStore();
  const runtimes = new Runtimes();
  const output = new OutputView();
  L.outputPanel.append(output.element);
  // The run's outcome ("Finished, exit code 0, ran in 41 ms"): in the run strip from 1100 px, in the
  // run-log header below that (on phones Output shows it there: the run row is the stepper's).
  const placeOutcome = () => output.placeReceipt(L.chartOnBoard() ? L.runOutcome : null);
  placeOutcome();
  L.onWideChange(placeOutcome);
  L.onNarrowChange(placeOutcome);
  // Phones: the Output tab's tooltip counts the output's lines; back to Code, the log is at its end.
  output.onLines = (lines) => L.setDockLines(lines);
  output.say = (text) => announcer.say(text);
  L.onDockChange((dock) => {
    if (dock === "peek") output.toEnd();
  });
  // Why the output can't stand beside the code (the layout's words), said in the notice.
  L.onSay((words) => notice.show(words, { tone: "info" }));
  const problemsView = new ProblemsView();
  L.problemsPanel.append(problemsView.element);
  const editorHelp = h("span", { id: "editor-help", hidden: true }, `Tab indents. To move on, press Escape and then Tab (Escape first closes suggestions or clears a selection), or press ${isMac() ? "Shift Option M" : "Control M"} so that Tab moves the focus. With code selected, Shift F10 opens its menu.`);
  L.editorPanel.append(editorHelp);
  // The Vim keys (Developer profile, off by default): their chunk loads only once they are on.
  const vimKeys = mountVimKeys({
    settings,
    status: L.status.vim,
    help: editorHelp,
    say: (text) => announcer.say(text),
    failed: (message) => notice.show(message),
  });
  root.style.setProperty("--code-size", `${settings.get().codeSize}px`);
  try {
    output.stdin.value = sessionStorage.getItem(STDIN_KEY) ?? "";
  } catch {
    // storage blocked
  }
  output.stdin.addEventListener("input", () => {
    try {
      sessionStorage.setItem(STDIN_KEY, output.stdin.value);
    } catch {
      // storage blocked
    }
  });

  // ---------------------------------------------------------------- storage and the writer lock
  let db: WorkspaceDb;
  let store: WorkspaceStore;
  let record: WorkspaceRecord;
  let tab: TabCoordinator | null = null;
  try {
    db = await openWorkspaceDb({
      onBlocking({ blockedVersion, close }) {
        // Another tab is clearing this computer (or a newer version needs the database).
        // Still starting up: nothing can be unsaved yet (and the editor state below isn't set up).
        if (root.dataset.state !== "ready") {
          close();
          notice.show("ExecFlow's data on this computer changed in another tab. Reload to continue.", { tone: "warning", action: { label: "Reload", run: () => location.reload() } });
          return;
        }
        // Being deleted: another tab is clearing this computer (a tab that missed its message).
        if (blockedVersion === null) {
          close();
          void clearedElsewhere();
          return;
        }
        void saves.flushAll().finally(() => {
          close();
          editors.setReadOnly(true);
          notice.show("A newer version of ExecFlow was opened in another tab.", { tone: "warning", action: { label: "Reload", run: () => location.reload() } });
        });
      },
      onTerminated() {
        notice.show("The browser closed ExecFlow's storage (it may have been cleared). Reload to continue.", { action: { label: "Reload", run: () => location.reload() } });
      },
    });
    store = createWorkspaceStore(db, { canWrite: () => tab?.canWrite() ?? false });
    record = await store.ensureWorkspace(WORKSPACE_NAME);
  } catch (e) {
    root.dataset.state = "failed";
    // The empty workspace's layout (no head, no panel), which shows the centre column again.
    root.dataset.files = "none";
    L.emptyHost.replaceChildren(
      h(
        "div",
        { class: "empty-state", "data-empty": "storage" },
        h("h2", { class: "empty-title" }, "ExecFlow can't open its storage"),
        h("p", { class: "empty-lede" }, isVersionError(e) ? "A newer version of ExecFlow is open in another tab. Reload this page." : `This browser refused to keep files for this site (${errorText(e)}). A private window or blocked site data can cause this.`),
      ),
    );
    return;
  }
  const ws = record.id;
  tab = createTabCoordinator(ws, {
    readRev: async () => (await store.getWorkspace(ws))?.rev ?? null,
    flush: async () => void (await saves.flushAll()),
    onStolen: () => saves.drop(),
  });
  store.onChange(relayChanges(tab, ws));
  const canWrite = () => tab?.canWrite() ?? false;
  // Each file's command-line arguments, kept with the workspace's UI state (track R, batch 3).
  output.useArgs({ load: async () => (await store.getUiState(ws)).args ?? {}, save: (path, text) => store.setRunArgs(ws, path, text) });

  // ---------------------------------------------------------------- editor, tree, tabs
  const open: OpenFile[] = [];
  /** Files with error diagnostics: the tree and the tabs mark them. */
  let errorPaths = new Set<WsPath>();
  let seq = 0;
  const newId = () => `f${++seq}`;
  const fileOf = (id: FileId | null) => (id ? (open.find((f) => f.id === id) ?? null) : null);
  let previousActive: FileId | null = null;

  // The editor chunk loads the first time a file is opened (editors.ts): until then `editors` is a
  // stand-in with nothing open, and `manager` is null. Code that needs a file open uses `manager`.
  const idle = noEditor();
  let editors: Editors = idle;
  let manager: EditorManager | null = null;
  let loadingEditor: Promise<EditorManager> | null = null;
  /** The split editor while it is open (Developer profile; split-view.ts, a lazy chunk). */
  let splitView: SplitView | null = null;
  /** Split in the code board's head (from 1100 px; Developer profile, with a file open). */
  const splitButton = h(
    "button",
    { type: "button", class: "board-tool split-toggle", id: "split-toggle", "aria-pressed": "false", hidden: true },
    icon("square-split-horizontal"),
    h("span", { class: "board-tool-label" }, "Split"),
  );
  /** The Flowchart view, a lazy chunk loaded when its tab or phone view first opens (see chartHost). */
  let chartView: FlowchartView | null = null;
  /**
   * The run strip's stepper (stage 3b): the Flowchart view hands it a traced run's steps (chartHost
   * steps); each step shown puts the line counts and the step's line in the code and the step on the
   * chart.
   */
  const stepper = createRunStepper(L.runSteps, L.runVars, {
    step: (src, k, user) => {
      manager?.showRunStep(src.fileId, { counts: src.model.lineCountsAt(k), now: src.model.step(k).line }, user);
      src.paint(k);
    },
    // A no-op when an edit has already cleared the file's marks (showRunStep): no transaction of
    // ours lands among the editor's reads of typed input.
    cleared: (fileId) => void manager?.showRunStep(fileId, null, false),
    // C and C++: "Run with steps" beside the sentence (ignored while a run is in progress).
    runWithSteps: () => void run({ steps: true }),
  });
  /**
   * Long lines wrap when Settings says so, and always below 900 px (option A, 2026-11-03): a phone's
   * code never scrolls sideways. The setting itself is kept as chosen.
   */
  const wrapsLines = () => settings.get().lineWrapping || L.narrow();
  L.onNarrowChange(() => editors.setPrefs({ lineWrapping: wrapsLines() }));
  function loadEditor(): Promise<EditorManager> {
    loadingEditor ??= import("../editor/editor-manager").then(
      ({ EditorManager }) => {
        manager ??= new EditorManager({
          parent: L.editorHost,
          prefs: { lineWrapping: wrapsLines(), suggestOnTyping: settings.get().suggestOnTyping, enterAcceptsTop: settings.get().enterAcceptsTop },
          readOnly: idle.readOnly,
          // Read at each suggestion request: import and #include names, and the -std settings
          // that decide which library names fit.
          library: {
            files: textFiles,
            standards: () => ({ c: settings.get().cStd, cpp: settings.get().cxxStd }),
          },
          // Other files' names (included headers, imported modules), read when they are needed.
          readFile: (path) => store.readFile(ws, path),
          hooks: {
            onActiveChange(id) {
              if (previousActive && previousActive !== id) void saves.save(previousActive);
              previousActive = id;
              afterActiveChange();
            },
            onDirtyChange(id, dirty) {
              tabs.setDirty(id, dirty);
              splitView?.refresh();
              // Phones have no tab strip: the top bar's file name says it too.
              if (id === editors.activeId) L.setCrumb(fileOf(id)?.path ?? null, dirty);
            },
            onDocChanged(id) {
              saves.schedule(id);
              sync.onLocalChange(); // the top bar shows the change at once, not after the autosave
              scheduleCheck(id);
              // An edit is the next step after a failed run: Run takes its filled style again.
              editedAfterRun();
              // The steps were of the text before this edit (the code's counts went with it).
              if (stepper.hasSteps() && stepper.fileId() === id) stepper.show(null);
              if (id === editors.activeId) chartView?.docChanged();
            },
            // Ln/Col in the editor's own update, not a frame of its own after the key (see showPosition).
            onSelectionChange: (_id, state) => {
              showPosition(state);
              chartView?.caretMoved();
            },
            onDiagnosticsChange: scheduleProblems,
            onRun: () => void run({ key: true }),
            onSave: () => void saveAndSync(),
          },
        });
        editors = manager;
        // How to leave the editor, read with it (WCAG 2.1.2: Tab indents here, so the way out is
        // said where it is needed, not only in the Shortcuts dialog). CodeMirror keeps attributes
        // it didn't set, so this one stays across files.
        manager.view?.contentDOM.setAttribute("aria-describedby", "editor-help");
        vimKeys.attach(manager);
        return manager;
      },
      (e: unknown) => {
        loadingEditor = null; // a later open tries again
        throw e;
      },
    );
    return loadingEditor;
  }
  // Every committed write in this tab (saves too) tells the editor's names index which stored
  // files changed; another tab's writes arrive through reloadFromStorage.
  store.onChange((e) => {
    if (e.ws === ws && e.paths.length && e.reason !== "sha" && e.reason !== "ui") manager?.indexChanged(e.paths);
  });
  // Heading for the files or the starters is a good sign a file opens next: fetch the editor then.
  // The first reason is kept on #app (data-editor-prefetch) for tests: the first-visit budget is the
  // shell alone, so a test can tell a hover or focus from a load that shouldn't have happened.
  const prefetchEditor = (e?: Event) => {
    root.dataset.editorPrefetch ??= e ? `${e.type} ${(e.target as Element | null)?.id || (e.currentTarget as Element | null)?.id || "?"}` : "restore";
    void loadEditor().catch(() => {});
  };
  for (const region of [L.sidebar, L.emptyHost]) {
    region.addEventListener("pointerover", prefetchEditor, { once: true });
    region.addEventListener("focusin", prefetchEditor, { once: true });
  }
  const focusEditor = () => manager?.host.focus();
  const tree = new FileTree(
    {
      open: (path, focus) => void openFile(path, { focus }),
      create: createEntry,
      rename: renameEntry,
      remove: (node) => void removeEntry(node),
      menu: (node, at) => openMenu(menuFor(node), at, { label: node ? `Actions for ${node.name}` : "File actions", returnFocus: (document.activeElement as HTMLElement) ?? L.treeHost }),
      expandedChanged: () => persistUi(),
    },
    "files-title",
  );
  L.treeHost.append(tree.element, tree.descriptions);
  // The empty space below the files: a click chooses nothing (New file then goes to the top level),
  // a right-click offers the top-level actions.
  L.treeHost.addEventListener("click", (e) => {
    if (!(e.target as Element).closest("[role=treeitem], .tree-new")) tree.clearSelection();
  });
  L.treeHost.addEventListener("contextmenu", (e) => {
    if ((e.target as Element).closest("[role=treeitem], .tree-new")) return;
    e.preventDefault();
    tree.clearSelection();
    openMenu(menuFor(null), { x: e.clientX, y: e.clientY }, { label: "File actions", returnFocus: moreButton });
  });
  const tabs = new TabStrip(
    {
      activate: (id) => void activate(id),
      close: (id) => void closeFile(id),
      focusEditor,
    },
    "editor-panel",
  );
  L.tabHost.append(tabs.element);

  // Sidebar actions: New file, New folder, Import files (the menu's first Workspace item, one press
  // away: Workbench), and a menu button for the rest.
  const newFileButton = h("button", { type: "button", class: "icon-btn", id: "new-file", "aria-label": "New file", title: "New file" }, icon("file-plus"));
  const newFolderButton = h("button", { type: "button", class: "icon-btn", id: "new-folder", "aria-label": "New folder", title: "New folder" }, icon("folder-plus"));
  const importButton = h("button", { type: "button", class: "icon-btn", id: "import-files", "aria-label": "Import files", title: "Import files" }, icon("upload-simple"));
  const moreButton = h("button", { type: "button", class: "icon-btn", id: "file-actions", "aria-label": "More file actions", title: "More file actions" }, icon("dots-three"));
  L.sidebarActions.append(newFileButton, newFolderButton, importButton, moreButton);
  newFileButton.addEventListener("click", () => startCreate("file"));
  newFolderButton.addEventListener("click", () => startCreate("dir"));
  importButton.addEventListener("click", () => void importFrom(false, targetDir()));
  // Capture snippet (an image of the selected lines, .claude/design/snippet-image/final-v3.md): the
  // file menu's item, the editor head's button and the code menu share one entry. `narrow` asks the
  // window now: where focus goes at close follows the width the student sees, and the layout's own
  // query can lag a resize until the next frame (WebKit kept it wide, so focus went to the hidden list).
  const snippet = createSnippetCapture({
    root, notice, editors: () => editors, view: () => manager?.view ?? null, fileOf,
    // Only the phone's drawer closes: the Files popover (1100 px and wider) stays under the dialog, so
    // focus goes back to More file actions in it, as it does in the sidebar between 900 and 1099 px.
    narrow: () => matchMedia(NARROW).matches, closeDrawer: () => void (matchMedia(NARROW).matches && L.closeDrawer()), filesButton: L.drawerToggle, fileActions: moreButton,
  });
  // The editor context menu: a right-click on selected code (or Shift+F10 with code selected).
  attachCodeMenu(L.editorHost, {
    view: () => manager?.view ?? null, activeId: () => editors.activeId, capture: (opener) => snippet.open(opener, "context"),
    notice, explainReadOnly, canWrite, mac: isMac(), root,
  });
  L.snippetButton.addEventListener("click", (e) => {
    // The second click of a double click does nothing (the Run rule).
    if (e.detail > 1) return;
    snippet.open(L.snippetButton, e.detail > 0 ? "head-pointer" : "head-key");
  });
  // Named groups: File (open, run, close, share, download), New, Change (rename, delete), Workspace (import and export), Selection (Capture snippet), File list (its width).
  menuButton(moreButton, "File actions", () => [
    ...menuFor(tree.selectedNode()),
    { label: "Import files", icon: "upload-simple", group: { caption: "Workspace" }, run: () => void importFrom(false, targetDir()) },
    { label: "Import a folder", icon: "folder-plus", run: () => void importFrom(true, targetDir()) },
    { label: "Export workspace (.zip)", icon: "download-simple", run: () => void exportWorkspace() },
    { label: "Choose files to download or share...", icon: "list-checks", run: () => void chooseFiles(moreButton) },
    { label: "Save as PDF...", icon: "printer", run: () => openPrint(moreButton) },
    ...snippet.menuItems(),
    ...widthItems(),
  ]);

  const targetDir = (): WsPath => {
    const node = tree.selectedNode();
    return node ? (node.kind === "dir" ? node.path : parentOf(node.path)) : "";
  };

  /** Why this tab can't write, in one sentence. */
  const readOnlyText = () => (tab?.reason === "no-locks" ? "This browser can't keep tabs in step, so this tab is read-only." : "This tab is read-only: the workspace is open for editing in another tab. Choose Edit here to edit in this tab.");
  function explainReadOnly(): boolean {
    if (canWrite()) return false;
    notice.show(readOnlyText(), { tone: "info" });
    return true;
  }

  function startCreate(kind: "file" | "dir", dir?: WsPath) {
    if (explainReadOnly()) return;
    if (!L.drawerOpen()) L.openDrawer();
    tree.startCreate(kind, dir);
  }

  // Flow rail (redesign 8): named groups, the item's own first: File (or Folder) with its name, New,
  // Change, then the More actions list's Workspace, Selection and File list. Shortcuts in the
  // notices' notation. In a read-only tab Rename and Delete stay, unavailable, with the reason.
  function menuFor(node: TreeNode | null): MenuItem[] {
    const dir = node ? (node.kind === "dir" ? node.path : parentOf(node.path)) : "";
    const items: MenuItem[] = [];
    if (node?.kind === "file" && !node.opaque) {
      items.push({ label: "Open", icon: "file", run: () => void openFile(node.path, { focus: true }) });
      if (detectLanguage(node.path)) items.push({ label: "Run", icon: "play-fill", shortcut: isMac() ? "Cmd+Enter" : "Ctrl+Enter", run: () => void openFile(node.path, { focus: false }).then(() => run()) });
      // Closing without a keyboard, for screen readers on touch (the tab's own x is mouse-only).
      const openTab = open.find((f) => f.path === node.path);
      if (openTab) items.push({ label: "Close tab", icon: "x", shortcut: "Alt+W", run: () => void closeFile(openTab.id) });
    }
    // Share link (.claude/design/batch5/share-link.md): any file, a read-only one too (the repository link works for it).
    if (node?.kind === "file") items.push({ label: "Share link...", icon: "link-simple", run: () => sync.share(node.path, focused()) });
    // Download (0.18.0): a file as itself, a folder as a .zip; a read-only GitHub file has no bytes here.
    if (node?.kind === "file" && !node.opaque) items.push({ label: "Download", icon: "download-simple", run: () => void downloadPaths([node.path]) });
    if (node?.kind === "dir") items.push({ label: "Download as .zip", icon: "download-simple", run: () => void downloadPaths([node.path]) });
    if (node && items.length) items[0].group = { caption: node.kind === "dir" ? "Folder" : "File", detail: node.name };
    items.push(
      { label: "New file", icon: "file-plus", group: { caption: "New" }, run: () => startCreate("file", dir) },
      { label: "New folder", icon: "folder-plus", run: () => startCreate("dir", dir) },
      { label: "New from example...", icon: "code-simple", run: () => openExamples() },
    );
    if (node) {
      const why = canWrite() ? {} : { unavailable: "Read-only in this tab", explain: () => void explainReadOnly() };
      items.push(
        { label: "Rename", icon: "pencil-simple", shortcut: "F2", group: { caption: "Change" }, ...why, run: () => (explainReadOnly() ? undefined : tree.startRename(node.path)) },
        { label: "Delete", icon: "trash", shortcut: "Delete", danger: true, ...why, run: () => void removeEntry(node) },
      );
    }
    return items;
  }

  // ---------------------------------------------------------------- autosave
  /**
   * The text each open file was loaded with or last saved as: what its unsaved typing is based on.
   * Every save is a compare-and-set against it (storage saveFile `expect`), so text that reached
   * storage some other way (a sync pull, an import, a program's file, another tab) is never
   * overwritten unseen: both versions are kept instead (keepBoth).
   */
  const based = new Map<FileId, string>();
  /** Replaces a clean open file's text (a pull, an import) and records it as the new base. */
  function replaceText(id: FileId, text: string): boolean {
    if (!editors.replaceContent(id, text)) return false;
    based.set(id, text);
    return true;
  }
  /** Conflict copies keepBoth made, for the sync report to name (reloadFromStorage collects them). */
  const copiesMade = new Map<FileId, { path: WsPath; copy: WsPath }>();
  /** What the last failed save said, for whoever asked for the save (the sync screens: flushSaves). */
  let saveFailure = "";
  /** Says a save failed, and remembers the sentence. Always false: the save's result. */
  function saveFailed(sentence: string): false {
    saveFailure = sentence;
    notice.show(sentence);
    return false;
  }

  /**
   * The stored text changed under unsaved typing. Like a sync conflict: the stored version keeps the
   * name and the open tab shows it; the typing is saved as a conflict copy next to it.
   */
  async function keepBoth(id: FileId, path: WsPath): Promise<boolean> {
    let theirs: string;
    try {
      theirs = await store.readFile(ws, path);
    } catch (e) {
      return saveFailed(`${nameOf(path)} couldn't be saved: ${storageMessage(e)}`);
    }
    // Typing pauses for the moment the copy is written, so nothing typed meanwhile is left out of it.
    editors.setReadOnly(true, id);
    try {
      const mine = editors.text(id) ?? "";
      const taken = new Set((await store.loadTree(ws)).map((e) => foldKey(e.path)));
      const copy = conflictName(path, new Date(), (p) => taken.has(foldKey(p)));
      await store.createFile(ws, copy, mine);
      const state = editors.state(id);
      if (state) editors.markSaved(id, state.doc);
      if (!replaceText(id, theirs)) based.set(id, theirs);
      copiesMade.set(id, { path, copy });
      await refreshTree();
      notice.show(`${nameOf(path)} changed outside the editor while you were typing. That version keeps the name; yours is saved as ${nameOf(copy)}.`, {
        tone: "warning",
        action: { label: `Open ${nameOf(copy)}`, run: () => void openFile(copy, { focus: true }) },
      });
      announcer.say(`${nameOf(path)} changed elsewhere. Your version is saved as ${nameOf(copy)}.`);
      return true;
    } catch (e) {
      return saveFailed(`${nameOf(path)} changed outside the editor while you were typing, and your version couldn't be saved as a copy (${storageMessage(e)}). It is still open here, unsaved.`);
    } finally {
      editors.setReadOnly(false, id);
    }
  }

  const saves = (() => {
    const timers = new Map<FileId, ReturnType<typeof setTimeout>>();
    const chains = new Map<FileId, Promise<boolean>>();

    async function write(id: FileId, durability: "default" | "strict"): Promise<boolean> {
      if (!editors.has(id) || !editors.isDirty(id)) return true;
      // A tab without the writer lock never writes (storage refuses too).
      if (!canWrite()) return false;
      const path = editors.path(id)!;
      const doc = editors.state(id)!.doc;
      const text = doc.toString();
      try {
        await store.saveFile(ws, path, text, { durability, expect: based.get(id) });
        based.set(id, text);
        editors.markSaved(id, doc);
        sync.onLocalChange();
        scheduleSyncCount();
        return true;
      } catch (e) {
        if (e instanceof StorageError && e.code === "changed") return keepBoth(id, path);
        return saveFailed(`${nameOf(path)} couldn't be saved: ${errorText(e)}`);
      }
    }

    function save(id: FileId, durability: "default" | "strict" = "default"): Promise<boolean> {
      clearTimeout(timers.get(id));
      timers.delete(id);
      const next = (chains.get(id) ?? Promise.resolve(true)).then(() => write(id, durability));
      chains.set(id, next);
      void next.finally(() => {
        if (chains.get(id) === next) chains.delete(id);
      });
      return next;
    }

    return {
      schedule(id: FileId) {
        clearTimeout(timers.get(id));
        timers.set(id, setTimeout(() => void save(id), AUTOSAVE_MS));
      },
      save,
      /** Saves every unsaved file now; resolves true if all of them were saved. */
      async flushAll(durability: "default" | "strict" = "default"): Promise<boolean> {
        const ids = new Set([...timers.keys(), ...chains.keys(), ...open.map((f) => f.id).filter((id) => editors.isDirty(id))]);
        const results = await Promise.all([...ids].map((id) => save(id, durability)));
        return results.every(Boolean);
      },
      /** The lock was taken without a handover: pending saves would race the new writer. */
      drop() {
        for (const t of timers.values()) clearTimeout(t);
        timers.clear();
      },
    };
  })();
  // The last save can't be relied on while the page goes away: also stash unsaved typing
  // synchronously (recover.ts), and use the stash on the next start (recoverTyping).
  function stashTyping() {
    if (!canWrite()) return;
    const dirty = open.filter((f) => editors.isDirty(f.id) && based.has(f.id));
    writeStash(ws, dirty.map((f) => ({ path: f.path, base: textHash(based.get(f.id)!), text: editors.text(f.id) ?? "" })));
  }
  addEventListener("pagehide", () => {
    stashTyping();
    void saves.flushAll();
  });
  addEventListener("beforeunload", stashTyping);
  // Only the writer stashes, so only the writer drops: closing the writer brings a read-only tab of
  // the same workspace into view, and that tab must leave the writer's stash for Edit here to use.
  addEventListener("pageshow", (e) => {
    if (e.persisted && canWrite()) dropStash(ws);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      stashTyping();
      void saves.flushAll();
    } else if (started && canWrite()) {
      // Still here: the saves started on hide carry the text.
      dropStash(ws);
    }
  });
  addEventListener("blur", () => void saves.flushAll());
  L.editorHost.addEventListener("focusout", () => {
    const id = editors.activeId;
    if (id) void saves.save(id);
  });

  async function saveAndSync() {
    const ok = await saves.flushAll("strict");
    if (!canWrite()) return void explainReadOnly();
    if (ok) await sync.syncNow();
  }

  // ---------------------------------------------------------------- tree data and UI state
  let entries: EntryMeta[] = [];
  /** Set once another tab clears this computer (clearedElsewhere): nothing opens or loads after it. */
  let wiped: Promise<void> | null = null;
  let uiQueued = false;
  /** The workspace's text files, one array per tree read (the editor caches by it). */
  let textFileList: { from: EntryMeta[]; paths: WsPath[] } | null = null;
  function textFiles(): WsPath[] {
    if (textFileList?.from !== entries) textFileList = { from: entries, paths: entries.filter((e) => e.kind === "file" && !e.opaque).map((e) => e.path) };
    return textFileList.paths;
  }

  async function refreshTree() {
    entries = await store.loadTree(ws);
    tree.setEntries(entries);
    renderEmpty();
    // New, renamed, deleted and imported files change the unsynced count too.
    scheduleSyncCount();
  }

  /** Keeps which files are open (and which folders) at once: a reload right after must find them. */
  function persistUi() {
    if (uiQueued) return;
    uiQueued = true;
    queueMicrotask(() => {
      uiQueued = false;
      if (!canWrite()) return;
      const ui: UiState = {
        openTabs: open.map((f) => f.path),
        activePath: fileOf(editors.activeId)?.path ?? null,
        expanded: tree.expandedPaths(),
      };
      void store.setUiState(ws, ui).catch(() => {});
    });
  }

  // ---------------------------------------------------------------- opening, switching, closing
  const opening = new Map<WsPath, Promise<OpenFile | null>>();

  function openFile(path: WsPath, options: { focus?: boolean; activate?: boolean } = {}): Promise<OpenFile | null> {
    const pending = opening.get(path);
    if (pending) return pending;
    // Opening can wait for storage and, the first time, for the editor to download. If the user
    // has moved on meanwhile (into a menu, a dialog or a text field), the file opens without taking
    // focus. (The tree redraws its items while a file opens, so "the same element" can't be the test.)
    const focusedAtStart = document.activeElement;
    const focusStayed = () => {
      const now = document.activeElement;
      return now === focusedAtStart || !(now instanceof Element) || (!now.closest(".menu, dialog[open]") && !isTyping(now));
    };
    const job = (async () => {
      const entry = entries.find((e) => e.path === path) ?? (await store.getEntry(ws, path));
      if (!entry || entry.kind !== "file") return null;
      if (entry.opaque) {
        notice.show(`${nameOf(path)} is read-only (binary or special file), so it can't be shown here. It stays in the repository as it is.`, { tone: "info" });
        return null;
      }
      let file = open.find((f) => f.path === path);
      if (!file) {
        file = { id: newId(), path };
        const at = open.findIndex((f) => f.id === editors.activeId);
        open.splice(at < 0 ? open.length : at + 1, 0, file);
      }
      if (options.activate !== false) await activate(file.id);
      if (options.focus && focusStayed()) {
        if (L.narrow()) {
          L.closeDrawer(false);
          L.showView("code");
        } else L.closeDrawer(false); // the Files popover (1100 px and wider) has done its job
        focusEditor();
      }
      return file;
    })().finally(() => opening.delete(path));
    opening.set(path, job);
    return job;
  }

  /** Shows an open file, loading its text again if the editor dropped it to save memory. */
  async function activate(id: FileId) {
    const file = fileOf(id);
    if (!file) return;
    const drop = (message: string) => {
      notice.show(message);
      if (open.includes(file)) open.splice(open.indexOf(file), 1);
      renderTabs();
    };
    // The file's grammar is a chunk of its own (editor/language-support.ts): fetched with the
    // editor's, and waited for with the text, so the file opens highlighted. If it can't load, the
    // file opens as plain text and the editor adds the grammar when a later try gets it.
    const grammar = loadLanguage(languageForPath(file.path)).catch(() => {});
    let ed: EditorManager;
    try {
      ed = await loadEditor();
    } catch {
      return drop(`The editor couldn't load, so ${nameOf(file.path)} can't be shown. Check the connection, then open it again.`);
    }
    if (!ed.has(id)) {
      let text: string;
      try {
        [text] = await Promise.all([store.readFile(ws, file.path), grammar]);
      } catch (e) {
        return drop(`${nameOf(file.path)} couldn't be opened: ${errorText(e)}`);
      }
      if (!ed.has(id)) {
        ed.open(id, file.path, text, { activate: true });
        based.set(id, text);
      } else ed.activate(id);
    } else {
      ed.activate(id);
    }
    renderTabs();
    persistUi();
  }

  async function closeFile(id: FileId) {
    const file = fileOf(id);
    if (!file) return;
    const index = open.indexOf(file);
    const neighbour = open[index + 1] ?? open[index - 1] ?? null;
    // Files autosave, so a tab is never unsaved for long: save now, then close.
    const saved = await saves.save(id);
    if (!editors.close(id, { next: neighbour && editors.has(neighbour.id) ? neighbour.id : null }).closed) {
      const ok = await confirmDialog({
        title: `Close ${nameOf(file.path)} without saving?`,
        body: [saved ? "It has changes that weren't saved yet." : "Its latest changes couldn't be saved. Closing it loses them."],
        confirm: "Close without saving",
        danger: true,
      });
      if (!ok) return;
      editors.close(id, { force: true, next: null });
    }
    based.delete(id);
    open.splice(open.indexOf(file), 1);
    if (editors.activeId === null && neighbour && open.includes(neighbour)) await activate(neighbour.id);
    renderTabs();
    persistUi();
    afterActiveChange();
  }

  /** The failed run's first error, for the editor head's error jump (renderJump). */
  let runError: Problem | null = null;
  /** Its exception class as the tool reported it (liftError's head). */
  let runErrorCode: string | undefined;
  /**
   * The last finished run's file, and whether that run failed and nothing was edited since (decision
   * 1, limited by the owner on 2026-10-24 to the file that failed): see renderLastRun.
   */
  let lastRun: { path: WsPath; failed: boolean } | null = null;

  /**
   * The failed run's error follows its file: renamed, the jump and the lifted exception name the new
   * path (and open it); deleted, both go (review B, 2026-10-18: they kept the old name and a click
   * did nothing).
   */
  function followError(from: WsPath, to: WsPath | null) {
    // The last run's file is followed too: renamed, the header names it and Run still steps back
    // there; deleted, the header keeps its old name and Run steps back nowhere.
    if (lastRun?.path === from && to !== null) {
      lastRun = { ...lastRun, path: to };
      renderLastRun();
    }
    if (!runError || runError.path !== from) return;
    runError = to === null ? null : { ...runError, path: to };
    renderJump();
    output.relift(runError ? liftError(runError, runErrorCode) : null);
  }

  function renderTabs() {
    tabs.set(open.map((f) => ({ id: f.id, path: f.path, dirty: editors.isDirty(f.id), readOnly: false, errors: errorPaths.has(f.path) })), editors.activeId);
    const active = editors.activeId;
    if (active && open.length) {
      L.editorPanel.setAttribute("role", "tabpanel");
      L.editorPanel.setAttribute("aria-labelledby", `tab-${active}`);
    } else {
      L.editorPanel.removeAttribute("role");
      L.editorPanel.removeAttribute("aria-labelledby");
    }
    L.setCrumb(fileOf(active)?.path ?? null, active !== null && editors.isDirty(active));
    // Below 900 px there is no tab strip: the drawer's tree marks the files open in a tab.
    tree.setOpenFiles(L.narrow() ? new Set(open.map((f) => f.path)) : new Set());
    renderJump();
    // The split editor's heads name each pane's file (a rename, the editor moving).
    splitView?.refresh();
  }
  L.onNarrowChange(() => renderTabs());

  /** While start-up reopens the files left open last time: the one it shows first (see start). */
  let restoring: WsPath | null = null;
  /** The file start-up is reopening, while it exists and nothing is open yet. */
  const reopening = () =>
    restoring !== null && editors.activeId === null && entries.some((e) => e.path === restoring && e.kind === "file" && !e.opaque) ? restoring : null;

  /**
   * The layout's state, read by app.css. data-open: the editor head and Run show, because a file is
   * open, start-up is reopening one, or a program is still running or waiting (its Stop, its output
   * and its input field stay even after its file is closed or deleted: review B, 2026-10-18).
   * data-files="none": the empty workspace's layout (no panel and no view switch, the starters
   * lead), only with no files and nothing running. data-restoring: Run keeps its place, unseen,
   * until the reopened file can run.
   */
  function renderShell() {
    const running = root.dataset.run === "running" || root.dataset.run === "waiting";
    const back = reopening() !== null;
    const open = editors.activeId !== null || back || running;
    root.dataset.open = String(open);
    root.dataset.files = tree.isEmpty && !running ? "none" : "some";
    // Nothing open: Run is shown disabled, still a Tab stop that says why (Workbench Pro, item 7).
    if (open) {
      L.runButton.removeAttribute("aria-disabled");
      L.runButton.removeAttribute("aria-describedby");
    } else {
      L.runButton.setAttribute("aria-disabled", "true");
      L.runButton.setAttribute("aria-describedby", "run-why");
    }
    root.toggleAttribute("data-restoring", back);
    if (root.dataset.files === "none" && L.view() !== "code") L.showView("code");
  }

  function renderEmpty() {
    const none = editors.activeId === null;
    L.editorPanel.dataset.empty = String(none);
    L.editorHost.inert = none;
    renderShell();
    if (!none) return L.emptyHost.replaceChildren();
    const back = reopening();
    L.emptyHost.replaceChildren(
      back
        ? openingFile(nameOf(back))
        : tree.isEmpty
          ? emptyWorkspace(
              {
                newFile: () => startCreate("file"),
                create: (lang) => void createStarter(lang),
                importFiles: () => void importFrom(false, ""),
                importFolder: () => void importFrom(true, ""),
                connect: () => sync.connect(),
                examples: (opener) => openExamples(opener),
              },
              false,
            )
          : noFileOpen(),
    );
  }

  function afterActiveChange() {
    const file = fileOf(editors.activeId);
    tree.setActive(file?.path ?? null);
    output.showArgsFor(file?.path ?? null);
    renderTabs();
    renderEmpty();
    const lang = file ? detectLanguage(file.path)?.id ?? null : null;
    runtimes.prepare(lang);
    if (lang === "python" && file) scheduleCheck(file.id);
    renderStatus();
    renderLastRun();
    schedulePosition();
    // The stepper shows the open file's run only; the chart's redraw brings it back (if it has one).
    if (stepper.fileId() !== null && stepper.fileId() !== editors.activeId) stepper.show(null);
    chartView?.fileChanged();
    checksView?.refresh();
    // The run strip's count names a line of the open file.
    scheduleProblems();
    splitButton.hidden = !developerTools(settings.get()) || editors.activeId === null;
  }

  // ---------------------------------------------------------------- creating, renaming, deleting
  function storageMessage(e: unknown): string {
    return e instanceof StorageError ? e.message : errorText(e);
  }

  async function createEntry(kind: "file" | "dir", path: WsPath): Promise<string | null> {
    if (explainReadOnly()) return "This tab is read-only.";
    try {
      if (kind === "file") await store.createFile(ws, path, starterText(path, entries.filter((e) => e.kind === "file").map((e) => e.path)));
      else await store.createDir(ws, path);
    } catch (e) {
      return storageMessage(e);
    }
    await refreshTree();
    if (kind === "file") await openFile(path, { focus: true });
    else tree.reveal(path);
    return null;
  }

  async function createStarter(lang: LanguageId) {
    if (explainReadOnly()) return;
    const language = LANGUAGES.find((l) => l.id === lang)!;
    const path = language.defaultFilename;
    try {
      if (!entries.some((e) => foldKey(e.path) === foldKey(path))) await store.createFile(ws, path, language.sample);
    } catch (e) {
      return notice.show(storageMessage(e));
    }
    await refreshTree();
    await openFile(path, { focus: true });
    announcer.say(`Created ${path}. Press ${isMac() ? "Command" : "Control"} Enter to run it.`);
  }

  async function renameEntry(from: WsPath, to: WsPath): Promise<string | null> {
    if (explainReadOnly()) return "This tab is read-only.";
    await saves.flushAll();
    let moved: { from: WsPath; to: WsPath }[];
    try {
      moved = await store.renamePath(ws, from, to);
    } catch (e) {
      return storageMessage(e);
    }
    for (const m of moved) {
      const file = open.find((f) => f.path === m.from);
      if (file) {
        file.path = m.to;
        if (editors.has(file.id)) editors.rename(file.id, m.to);
      } else {
        editors.movePending(m.from, m.to);
      }
      recordMove(m.from, m.to);
      followError(m.from, m.to);
    }
    tree.moved(from, to);
    await refreshTree();
    renderTabs();
    renderStatus();
    // The open file may have a new name: its checks are read from where they moved.
    checksView?.refresh();
    persistUi();
    tree.reveal(to);
    return null;
  }

  async function removeEntry(node: TreeNode) {
    if (explainReadOnly()) return;
    const inside = node.kind === "dir" ? entries.filter((e) => e.kind === "file" && isInside(e.path, node.path)).length : 0;
    const body = [
      node.kind === "dir"
        ? inside
          ? `The folder and the ${plural(inside, "file")} in it are deleted from this computer.`
          : "The empty folder is deleted from this computer."
        : `${node.name} is deleted from this computer.`,
    ];
    // A program's practice checks go with it (storage deletes both).
    const cases = node.kind === "file" ? entries.find((e) => e.kind === "file" && e.path === casesPathFor(node.path)) : undefined;
    if (cases) body.push(`Its practice checks, ${shown(nameOf(cases.path))}, are deleted with it.`);
    if (node.opaque && sync.connected()) body.push("It came from GitHub as a read-only file, so the next sync brings it back. Delete it on GitHub to remove it for good.");
    else if (sync.connected()) body.push("The next sync deletes it from the GitHub repository too (its history keeps old versions).");
    const ok = await confirmDialog({ title: `Delete ${node.name}?`, body, confirm: "Delete", danger: true });
    if (!ok) return;
    await saves.flushAll();
    let deleted: WsPath[];
    try {
      deleted = await store.deletePath(ws, node.path);
    } catch (e) {
      return notice.show(storageMessage(e));
    }
    for (const path of deleted) {
      const file = open.find((f) => f.path === path);
      if (file) {
        editors.close(file.id, { force: true, next: null });
        based.delete(file.id);
        open.splice(open.indexOf(file), 1);
      } else {
        editors.movePending(path, null);
      }
      recordMove(path, null);
      followError(path, null);
    }
    if (editors.activeId === null && open.length) await activate(open[open.length - 1].id);
    await refreshTree();
    renderTabs();
    afterActiveChange();
    persistUi();
    announcer.say(`Deleted ${node.name}.`);
    // The list with the focus, or Files when the list is a closed popover (1100 px and wider: a
    // delete from Search), so the focus never drops to the page.
    if (L.chartOnBoard() && !L.drawerOpen()) L.drawerToggle.focus();
    else tree.focus();
  }

  // ---------------------------------------------------------------- import and export
  async function importFrom(folder: boolean, dir: WsPath) {
    if (explainReadOnly()) return;
    const target = (name: string) => (dir ? `${dir}/${name}` : name);
    // The picker opens first, inside the click (Safari's user activation would not outlast the reads);
    // the room left is read meanwhile and is waited for only once files are chosen.
    const budget = (async () => {
      const before = new Map((await store.loadTree(ws)).map((e) => [foldKey(e.path), e]));
      const stats = await store.workspaceStats(ws).catch(() => null);
      return stats
        ? {
            files: stats.limits.maxFiles - stats.files,
            bytes: stats.limits.maxBytes - stats.bytes,
            isNew: (name: string) => before.get(foldKey(target(name)))?.kind !== "file",
          }
        : undefined;
    })().catch(() => undefined); // storage checks the exact limits again on import
    const picked = await pickFiles(folder, budget);
    if (!picked) return;
    const existing = new Map((await store.loadTree(ws)).map((e) => [foldKey(e.path), e]));
    const targets = picked.files.map((f) => target(f.name));
    const clashes = targets.filter((p) => existing.get(foldKey(p))?.kind === "file");
    const clashKeys = new Set(clashes.map(foldKey));
    let replace = false;
    if (clashes.length) {
      replace = await confirmDialog({
        title: `Replace ${plural(clashes.length, "file")}?`,
        body: [`${listNames(clashes.map(nameOf))} already ${clashes.length === 1 ? "exists" : "exist"} here. Replace ${clashes.length === 1 ? "it" : "them"} with the imported ${clashes.length === 1 ? "copy" : "copies"}? This can't be undone.`],
        confirm: "Replace",
        cancel: "Keep mine",
        danger: true,
      });
    }
    let result;
    try {
      result = await store.importFiles(ws, dir, picked.files, { replace });
    } catch (e) {
      return notice.show(storageMessage(e));
    }
    // Replaced files that are open take the imported text.
    for (const path of result.replaced) {
      const file = open.find((f) => f.path === path);
      if (file && editors.has(file.id)) replaceText(file.id, await store.readFile(ws, path));
    }
    await refreshTree();
    // Files the user chose to keep aren't "left out" news.
    const refused = [...picked.skipped, ...result.refused.filter((r) => replace || !r.path || !clashKeys.has(foldKey(r.path)))];
    const summary = describeImport({ added: result.added.length + result.replaced.length, refused, hidden: result.hidden.map((x) => x.path) });
    const opener = moreButton;
    notice.show(summary.text, { tone: summary.tone, action: summary.folded ? { label: "Show all", run: () => showRefusals(refused, opener) } : undefined });
    const first = result.added[0] ?? result.replaced[0];
    if (first) {
      tree.reveal(first);
      if (detectLanguage(first)) await openFile(first);
    }
  }

  /** Downloads a file as itself, or a folder or several picks as a .zip (0.18.0). */
  async function downloadPaths(picks: readonly WsPath[], shown?: ReadonlySet<string>) {
    await saves.flushAll();
    try {
      const { count, skipped, name, zip } = await downloadPicked(store, ws, picks, record.name, shown);
      const leftOut = skipped.length ? ` Left out ${listNames(skipped.map(nameOf))}: read-only files from GitHub are only stored there.` : "";
      if (!count) notice.show(skipped.length ? `Nothing to download.${leftOut}` : "Nothing to download: there are no files in it.", { tone: "info" });
      else notice.show(`Saved ${zip ? `${plural(count, "file")} as ${name}` : name}.${leftOut}`, { tone: "success", brief: !leftOut });
    } catch (e) {
      notice.show(`The download didn't work: ${errorText(e)}`);
    }
  }

  /** "Choose files to download or share..." (choose-files-dialog.ts, a lazy chunk). */
  let chooseChunk: Promise<typeof import("./choose-files-dialog")> | null = null;
  async function chooseFiles(opener: HTMLElement | null) {
    await saves.flushAll();
    try {
      const m = await (chooseChunk ??= import("./choose-files-dialog").catch((e: unknown) => {
        chooseChunk = null;
        throw e;
      }));
      await m.openChooseFiles({
        files: () => store.loadRunFiles(ws, ""),
        readOnly: entries.filter((e) => e.kind === "file" && e.opaque).map((e) => e.path),
        initial: tree.selectedNode()?.path ?? null,
        workspace: record.name,
        download: (picks, shown) => downloadPaths(picks, shown),
        origin: location.origin,
      }, opener);
    } catch (e) {
      notice.show(`Choose files couldn't open: ${errorText(e)}`);
    }
  }

  async function exportWorkspace() {
    await saves.flushAll();
    try {
      const { count, skipped } = await exportZip(store, ws, record.name);
      notice.show(`Saved ${plural(count, "file")} as a .zip.${skipped.length ? ` Left out ${listNames(skipped.map(nameOf))}: read-only files from GitHub are only stored there.` : ""}`, { tone: "success", brief: !skipped.length });
    } catch (e) {
      notice.show(`The export didn't work: ${errorText(e)}`);
    }
  }

  // ---------------------------------------------------------------- error help (a lazy chunk)
  let helpChunk: Promise<RenderHelp> | null = null;
  let renderHelp: RenderHelp | null = null;
  let renderLimit: typeof import("./error-help-view").renderLimitHelp | null = null;
  /**
   * The plain-language error help (error-help-view.ts and its table), loaded once a run starts or
   * a problem is listed. It only adds words under an error: if it can't load, the errors show as
   * before, and the next run or problem tries again.
   */
  function loadHelp(): Promise<RenderHelp> {
    helpChunk ??= import("./error-help-view").then(
      (m) => {
        renderLimit = m.renderLimitHelp;
        return (renderHelp = m.renderHelp);
      },
      (e: unknown) => {
        helpChunk = null;
        throw e;
      },
    );
    return helpChunk;
  }
  /** Counts runs, so help that arrives late is never added to a newer run's header. */
  let runSerial = 0;
  function showRunHelp(d: ToolDiagnostic | undefined) {
    if (!d) return;
    const serial = runSerial;
    const show = (render: RenderHelp) => {
      if (serial === runSerial) output.setHelp(render(d, "run-help"));
    };
    if (renderHelp) show(renderHelp);
    else loadHelp().then(show, () => {});
  }

  // ---------------------------------------------------------------- problems and the Python check
  let problemsFrame = 0;
  function scheduleProblems() {
    problemsFrame ||= requestAnimationFrame(() => {
      problemsFrame = 0;
      const list = editors.problems();
      problemsView.set(list);
      if (problemsView.wantsHelp) loadHelp().then((render) => problemsView.useHelp(render), () => {});
      const withErrors = new Set(list.filter((p) => p.severity === "error" && p.path).map((p) => p.path!));
      if (withErrors.size !== errorPaths.size || [...withErrors].some((p) => !errorPaths.has(p))) {
        errorPaths = withErrors;
        tree.setErrors(errorPaths);
        renderTabs();
      }
      const counts = countProblems(list);
      {
        const { problems: tab, count } = L.panelTabs;
        count.textContent = counts.total ? String(counts.total) : "";
        count.dataset.count = String(counts.total);
        count.dataset.errors = String(counts.errors);
        tab.setAttribute("aria-label", counts.total ? `Problems, ${describeCounts(counts)}` : "Problems");
        // Phones: the dock's Output tab carries the count too (the mock's "Output 1").
        L.setDockCount(counts.total, counts.errors, counts.total ? describeCounts(counts) : "");
      }
      renderProblemsCount(list, counts);
      // The collapsed panel opens for the first problem of the session (as it does for every run).
      // From 1100 px the run strip's count shows it already: the console stays its head until a
      // run, never a tall empty Output (owner, 2026-11-02).
      if (counts.total && !problemsSeen) {
        problemsSeen = true;
        if (!L.chartOnBoard()) L.expandPanel();
      }
      // The error jump and the lifted exception go with their error (deleted, or no longer in the
      // build's results), so the header never names a place Problems no longer has.
      if (runError && !list.some((p) => p.channel === "build" && p.severity === "error" && p.path === runError!.path)) {
        runError = null;
        renderJump();
        output.relift(null);
      }
    });
  }
  let problemsSeen = false;
  problemsView.onOpen = (p) => void revealProblem(p);
  /**
   * The count (phones: in the run row; layout.ts keeps it out of the page elsewhere, where the
   * Problems tab carries the number): "No problems", or "1 problem, line 12" (the first one in the
   * open file; "2 problems, in calc.py" when none is in it), in the danger colour while there are
   * errors. Words, so the state never rests on the colour or the icon.
   */
  let countKey = "";
  function renderProblemsCount(list: readonly Problem[], counts: ReturnType<typeof countProblems>) {
    const active = fileOf(editors.activeId)?.path ?? null;
    const first = list.find((p) => p.path !== null && p.path === active) ?? list.find((p) => p.path !== null) ?? null;
    const what = counts.total === 1 ? "1 problem" : `${counts.total} problems`;
    const where = !first ? "" : first.path === active ? `, line ${first.line}` : `, in ${nameOf(first.path!)}`;
    const words = counts.total ? `${what}${where}` : "No problems";
    const tone = counts.errors ? "error" : counts.total ? "warning" : "none";
    const key = `${words}\n${tone}`;
    if (key === countKey) return;
    countKey = key;
    const button = L.problemsButton;
    button.dataset.count = String(counts.total);
    button.dataset.tone = tone;
    button.firstElementChild!.replaceWith(icon(tone === "error" ? "x-circle" : tone === "warning" ? "warning" : "check-circle"));
    L.problemsWords.textContent = words;
  }
  // The count discloses the list (aria-expanded, layout.ts). It sits in the run row on phones:
  // it opens the list over the code (Output, on Problems), closes it to the code, and keeps the focus (set here because
  // WebKit doesn't focus a clicked button). Elsewhere the Problems tab takes the focus.
  L.problemsButton.addEventListener("click", () => {
    const open = L.problemsButton.getAttribute("aria-expanded") === "true";
    if (L.narrow()) {
      if (open) L.setDock("peek");
      else L.showView("problems");
      L.problemsButton.focus();
      return;
    }
    L.showPanelTab(open ? "output" : "problems");
    L.panelTabs.problems.focus();
  });

  async function revealProblem(p: Problem) {
    if (!p.path) return;
    const file = await openFile(p.path, { focus: false });
    if (!file || !editors.has(file.id)) return;
    if (L.narrow()) L.showView("code");
    const rows = editors.problems().filter((q) => q.id === file.id && q.line === p.line);
    const match = rows.find((q) => q.message === p.message) ?? rows[0];
    if (match?.from !== undefined) editors.reveal(file.id, match.from, match.to);
    else {
      const doc = editors.state(file.id)!.doc;
      editors.reveal(file.id, doc.line(Math.min(Math.max(1, p.line), doc.lines)).from);
    }
  }

  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleCheck(id: FileId) {
    const path = editors.path(id);
    if (!path || detectLanguage(path)?.id !== "python") return;
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => void runCheck(id), CHECK_MS);
  }
  async function runCheck(id: FileId) {
    const ed = manager;
    if (!ed?.has(id) || runtimes.state("python") !== "ready") return;
    const ticket = ed.beginBuild([id], { channel: "check" });
    const source = ticket.sources[0];
    if (!source) return ed.cancelBuild(ticket);
    const found = await runtimes.check(source.path, source.text);
    if (found === null) ed.cancelBuild(ticket);
    else ed.endBuild(ticket, found);
  }

  // ---------------------------------------------------------------- running
  function setRunning(state: "idle" | "running" | "waiting") {
    root.dataset.run = state;
    const running = state !== "idle";
    L.runButton.dataset.running = String(running);
    L.runLabel.textContent = running ? "Stop" : "Run";
    // The shortcut is in the tooltip and aria-keyshortcuts, not drawn inside the button.
    L.runButton.title = running ? `Stop (${isMac() ? "Cmd" : "Ctrl"}+.)` : `Run (${isMac() ? "Cmd" : "Ctrl"}+Enter)`;
    L.runButton.setAttribute("aria-keyshortcuts", `${ariaMod()}+${running ? "Period" : "Enter"}`);
    L.runButton.querySelector(".run-icon")!.replaceChildren(icon(running ? "stop-fill" : "play-fill"));
    L.panelActions.querySelector<HTMLButtonElement>("#restart-python")!.disabled = running;
    // A run in progress keeps Stop and the panel on screen, even with no file open.
    renderShell();
    renderStatus();
  }

  /**
   * After a failed run Run steps back to the secondary (outline) style until the next edit or run:
   * the next step is a fix, not a re-run. It stays enabled, with its label, id and shortcut. Only
   * while the file that failed is open (owner, 2026-10-24): any other file's Run is its own,
   * filled. And while another file is open the run-log header says whose run it shows ("Last run:
   * util.c"), so a never-run file doesn't seem to have failed (B11).
   */
  function renderLastRun() {
    const active = fileOf(editors.activeId)?.path ?? null;
    if (lastRun?.failed && lastRun.path === active) root.dataset.lastRun = "failed";
    else delete root.dataset.lastRun;
    const running = root.dataset.run === "running" || root.dataset.run === "waiting";
    // The name, or the path when the open file has the same name (lab1/util.c is not lab2/util.c).
    const owner = active !== null && lastRun && lastRun.path !== active && nameOf(lastRun.path) === nameOf(active) ? lastRun.path : nameOf(lastRun?.path ?? "");
    if (lastRun && !running) output.showRunOwner(owner, lastRun.path !== active);
  }

  /** An edit after a failed run (in any file: the fix may be in a file the program uses). Cheap per key. */
  function editedAfterRun() {
    if (!lastRun?.failed) return;
    lastRun = { ...lastRun, failed: false };
    renderLastRun();
  }

  /**
   * "Error in calc.py, line 2" in the editor head while the failed run's first error is in a file
   * other than the active one; it opens that line the way its Problems row does.
   */
  function renderJump() {
    const show = runError !== null && runError.path !== null && fileOf(editors.activeId)?.path !== runError.path;
    L.errorJump.hidden = !show;
    if (!show || !runError?.path) return;
    L.errorJumpWords.textContent = `Error in ${nameOf(runError.path)}, line ${runError.line}`;
    L.errorJump.title = runError.message.split("\n")[0];
  }
  L.errorJump.addEventListener("click", () => {
    if (runError) void revealProblem(runError);
  });

  /**
   * The header's lifted exception: "ZeroDivisionError" (the exception class, or "Error" for a
   * compiler error) at 600, the rest of the message, then "calc.py, line 2"; it opens that line.
   */
  function liftError(p: Problem, code: string | undefined): LiftedError {
    const message = p.message.split("\n")[0];
    const head = code && message.startsWith(code) ? code : "Error";
    return {
      head,
      rest: message.startsWith(head) ? message.slice(head.length) : `: ${message}`,
      where: `${nameOf(p.path ?? "")}, line ${p.line}`,
      open: () => void revealProblem(p),
    };
  }

  /**
   * When Run was pressed for the run in progress (0: none). It is set at once, before saving and
   * reading the files, so a second press of the same gesture (a double-click, Ctrl+Enter twice)
   * can't start a second run that wipes the first one's output; the runtime itself is busy only
   * once the program starts.
   */
  let runPressed = 0;
  /** Stop was pressed while the run was still starting: it ends before the program runs. */
  let stopAsked = false;
  /** Files renamed (to) or deleted (null) while a program runs: its diagnostics follow them. */
  let runMoves: Map<WsPath, WsPath | null> | null = null;
  const SAME_GESTURE_MS = 400;
  /**
   * Save as PDF's "Output of the last run": each file's last finished run this session (print-run.ts
   * reads it). In memory only, never stored or synced; it follows renames, goes with a delete, and
   * is dropped by "Sign out and clear this computer".
   */
  const runRecords = new Map<WsPath, RunRecord>();
  /**
   * Each file's last normal run, for the Checks tab's "Use the last run" (its input, arguments and
   * output), or why it can't be a case. This page only.
   */
  const lastRuns = new Map<WsPath, LastRun | string>();

  function recordMove(from: WsPath, to: WsPath | null) {
    // A file's arguments follow its rename and go with its delete (as they do in storage); so does its last run.
    output.argsMoved(from, to);
    for (const [path, record] of [...runRecords]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      runRecords.delete(path);
      if (to !== null) runRecords.set(to + path.slice(from.length), record);
    }
    const last = lastRuns.get(from);
    lastRuns.delete(from);
    if (last !== undefined && to !== null) lastRuns.set(to, last);
    // The file Run waited for is gone from its path: the waiting press goes with it.
    if (runAfterPack && (runAfterPack.path === from || runAfterPack.path.startsWith(from + "/"))) dropPackRun();
    if (!runMoves) return;
    for (const [k, v] of runMoves) if (v === from) runMoves.set(k, to);
    runMoves.set(from, to);
  }

  function stopRun() {
    if (!runPressed) return;
    if (runtimes.running) runtimes.stop();
    else stopAsked = true;
  }

  /**
   * Run, or Stop while a program runs. `repeat`: the second click of a double-click (the browser
   * decides what a double-click is), or a held key repeating. `key`: Ctrl+Enter, which has the
   * Stop key Ctrl+. beside it, so a second Ctrl+Enter right after the first is a double press.
   */
  async function run(how: { repeat?: boolean; key?: boolean; steps?: boolean } = {}) {
    // "Run with steps" (C and C++) never stops a run in progress: only Run's own button does.
    if (runPressed && how.steps) return;
    if (runPressed) {
      // The rest of the gesture that started the run: ignore it. (A plain click on Stop always stops.)
      if (how.repeat || (how.key && performance.now() - runPressed < SAME_GESTURE_MS)) return;
      return stopRun();
    }
    runPressed = performance.now();
    stopAsked = false;
    // The last build's "Run main.c" offer goes at once: pressed while this run starts, it would be Stop.
    output.offerMain(null);
    // A new run: Run takes its filled style again, and the last run's error jump goes.
    if (lastRun) lastRun = { ...lastRun, failed: false };
    runError = null;
    renderJump();
    setRunning("running");
    renderLastRun();
    try {
      await runProgram(how.steps === true);
    } finally {
      runPressed = 0;
      stopAsked = false;
      runMoves = null;
      setRunning("idle");
      renderLastRun();
    }
  }

  /**
   * The finished run's file (where it is now, if it moved meanwhile), and whether the run failed.
   * Its record for Save as PDF takes copies of the Output panel's log and of the header's result as
   * the run left them.
   */
  function finishedRun(path: WsPath, failed: boolean, moves: Map<WsPath, WsPath | null>, given: Pick<RunRecord, "stdin" | "args" | "code">) {
    lastRun = { path: moves.get(path) ?? path, failed };
    const now = moves.has(path) ? moves.get(path) : path;
    const receipt = document.getElementById("receipt");
    if (now) runRecords.set(now, { ...given, log: output.console.cloneNode(true), receipt: receipt && receipt.cloneNode(true), at: Date.now() });
  }

  /**
   * Run was pressed for this C or C++ file before the one-time download was in: it runs once the
   * download finishes, if it is still the open file and nothing else runs (B10, 2026-10-24). Run,
   * Download, done: two presses instead of Run, Download, Run again.
   */
  // Keyed by the open file's editor id too: a file renamed, deleted, or replaced at the same path
  // (a sync, delete and create) is not the file Run was pressed for.
  let runAfterPack: { path: WsPath; id: FileId } | null = null;
  const PACK_NOTICE = "C and C++ need a one-time download first. The button is in the Output panel.";
  /** The pack notice this code showed (by its exact words, never a part a file name could carry). */
  let packNotice: string | null = null;
  function showPackNotice(text: string) {
    packNotice = text;
    notice.show(text, { tone: "info" });
  }
  /** The notice above, cleared once its button has been used (only if it is still the one shown). */
  function clearPackNotice() {
    if (packNotice !== null && notice.text === shown(packNotice)) notice.clear();
    packNotice = null;
  }
  /** The press that waited for the download is dropped: nothing on screen may still promise it. */
  function dropPackRun() {
    runAfterPack = null;
    clearPackNotice();
    renderPack();
  }
  /** Whether a download was running at the last change: one that falls back to absent has failed. */
  let packWasDownloading = false;
  function runIfPackArrived() {
    const cpp = runtimes.cppRunner;
    if (!cpp || cpp.state === "checking") return;
    if (cpp.state === "downloading") {
      packWasDownloading = true;
      return;
    }
    const failed = packWasDownloading && cpp.state === "absent";
    packWasDownloading = false;
    if (cpp.state === "absent") {
      // A failed download ends the wait: a much later download must not run an old press.
      if (failed && runAfterPack) dropPackRun();
      return;
    }
    clearPackNotice();
    const queued = runAfterPack;
    runAfterPack = null;
    const open = fileOf(editors.activeId);
    if (queued === null || runPressed || cpp.state === "failed" || open?.path !== queued.path || open.id !== queued.id) return;
    void run();
  }

  /** "Run lab1/main.c" from a failed build of a file without main(): opens that file and runs it. */
  async function runOffered(path: WsPath) {
    // A run already starting or running: the offer is stale (Run removes it), never a Stop.
    if (runPressed) return;
    const file = await openFile(path, { focus: true });
    if (file && fileOf(editors.activeId)?.path === path) await run();
  }

  /** The help for a run stopped at its time or output limit (a lazy chunk, as the error help is). */
  function showLimitHelp(status: RunStatus, limits: { seconds: number; chars: number }) {
    const serial = runSerial;
    const show = () => {
      if (serial === runSerial && renderLimit) output.setHelp(renderLimit(status, limits, "run-help"));
    };
    if (renderLimit) show();
    else loadHelp().then(show, () => {});
  }

  /** `withSteps`: C and C++ "Run with steps" (a Python run is always traced; a normal C/C++ Run never is). */
  async function runProgram(withSteps = false) {
    const file = fileOf(editors.activeId);
    const ed = manager;
    if (!file || !ed) return notice.show("Open a Python, C or C++ file first, then run it.", { tone: "info" });
    const lang = detectLanguage(file.path)?.id;
    if (!lang) {
      return notice.show(
        isHeader(file.path)
          ? `${nameOf(file.path)} is a header: run the .c or .cpp file that includes it.`
          : `${nameOf(file.path)} isn't a Python, C or C++ file, so it can't run. Files ending .py, .c or .cpp do.`,
        { tone: "info" },
      );
    }
    if (runtimeOf(lang) === "cpp") {
      const cpp = (await runtimes.loadCpp()).runner;
      // The compiler worker answers "is the pack installed?" within moments of starting.
      await packChecked(cpp);
      if (cpp.state === "absent") {
        runAfterPack = { path: file.path, id: file.id };
        renderPack();
        L.showPanelTab("output");
        if (L.narrow()) L.showView("output");
        showPackNotice(PACK_NOTICE);
        output.focusPackButton();
        return;
      }
      if (cpp.state === "downloading") {
        runAfterPack = { path: file.path, id: file.id };
        renderPack();
        return showPackNotice(`The C/C++ download is still running. ${nameOf(file.path)} runs as soon as it finishes.`);
      }
    }
    // Arguments that can't be split (an unclosed quote, over a limit): the field explains, and
    // nothing runs. Focus moves there and reads the message; if it was there already, it is said.
    // The field is a lazy chunk: if it can't load, Run says so and runs nothing (the arguments are unknown).
    const args = await output.argsFor(file.path).catch((e: unknown) => e as Error);
    if (args instanceof Error) return notice.show(`The Arguments field couldn't load (${errorText(args)}), so nothing ran. Press Run again.`);
    if (!args.ok) {
      L.showPanelTab("output");
      if (L.narrow()) L.showView("output");
      if (output.explainArgs(args.reason)) announcer.say(args.reason);
      return;
    }
    notice.clear();
    const moves = new Map<WsPath, WsPath | null>();
    runMoves = moves;
    await saves.flushAll();
    const rootDir = lang === "python" ? "" : parentOf(file.path);
    let files: WorkspaceFile[];
    try {
      files = await store.loadRunFiles(ws, rootDir);
    } catch (e) {
      return notice.show(`Couldn't read the program's files: ${storageMessage(e)}`);
    }
    if (stopAsked) return notice.show(`Stopped before ${nameOf(file.path)} started.`, { tone: "info" });
    // The file itself was renamed or deleted while it was saved and read: run nothing stale.
    if (moves.has(file.path)) return notice.show(`${nameOf(file.path)} moved while it was getting ready to run. Press Run again.`, { tone: "info" });
    const paths = [...new Set([...files.map((f) => f.path), file.path])];
    const ids = paths.map((p) => ed.idForPath(p)).filter((id): id is FileId => id !== null);
    const ticket = ed.beginBuild(ids, { channel: "build", paths });
    const byPath = new Map(files.map((f) => [f.path, f]));
    for (const s of ticket.sources) byPath.set(s.path, { path: s.path, text: s.text });
    const current = settings.get();
    runSerial++;
    // The last run's steps go while this one runs (its own come with its trace).
    if (stepper.hasSteps()) stepper.show(null);
    output.begin(nameOf(file.path), args.shown);
    // Code the last run wrote and nobody kept is left out now (it would be built into this run).
    discardHeld("next-run");
    // Ready before the run can fail, so its help shows with the error (a failed load says nothing).
    loadHelp().catch(() => {});
    // The panel opens on Run (to its remembered height) and shows Output. In focus code it stays the
    // run strip, which reports the run (a program waiting for input shows its console). On phones the
    // code stays on screen with the run row (stage 4); Output's count shows a failure.
    L.showPanelTab("output", false, true);
    setRunning("running");
    output.setPhase(lang === "python" ? "running" : "compiling", lang === "python" ? "Running" : "Compiling");
    const steps = withSteps && lang !== "python";
    announcer.say(steps ? `Running ${nameOf(file.path)} with steps.` : `Running ${nameOf(file.path)}.`);
    // Why the last run with steps couldn't record them (for a bug report; never shown as an error).
    delete L.runSteps.dataset.stepsUnavailable;
    // What this run is given and runs, for its record (Save as PDF's "Output of the last run").
    const given = { stdin: output.stdin.value, args: args.shown, code: byPath.get(file.path)?.text ?? "" };
    // What this run read and printed, for "Use the last run" in the Checks tab: the Input box's text
    // (given.stdin), then each line typed while it ran; its standard output, up to a case's length.
    const typed: string[] = [];
    let printed = "";
    let printedAll = true;
    try {
      const { result, summary } = await runtimes.run(
        {
          lang, entry: file.path, files: [...byPath.values()], stdin: given.stdin, args: args.args, limits: runLimits(current), build: buildOptions(current),
          // Only a run with steps carries the flag: a normal Run's request is as it always was.
          ...(steps ? { steps: true } : {}),
        },
        {
          onOutput: (stream, text) => {
            output.write(stream, text);
            if (stream !== "stdout" || !printedAll) return;
            if (printed.length + text.length > MAX_CASE_TEXT) printedAll = false;
            else printed += text;
          },
          onPhase: (phase, detail, progress) => output.setPhase(phase, phaseLabel(phase, detail, lang, progress)),
          onInputRequest: () => {
            setRunning("waiting");
            // The header adds "(timer paused)": time spent waiting doesn't count.
            output.setPhase("waiting", "Waiting for input");
            // The field the program waits on must be in view: the panel may have been collapsed, or
            // Problems (on a phone, the Code view) chosen, while it ran (review B, 2026-10-18).
            L.showPanelTab("output");
            if (L.narrow()) L.showView("output");
            output.waitInput((line) => {
              if (line !== null) typed.push(line);
              setRunning("running");
              output.setPhase("running", "Running");
              runtimes.provideInput(line);
            });
          },
        },
      );
      // Flow Board run trace: the chart shows the path this run took (Python; C and C++ with steps).
      noteRun(file.id, byPath.get(file.path)?.text ?? "", result.trace);
      // Its steps come from the chart (the stepper, the code's counts): with the view not loaded yet
      // (a phone that never opened the chart), it loads and draws off screen. Once loaded, its own
      // run listener does that. A plain C or C++ run has no trace, but its one sentence and "Run with
      // steps" come from the chart too, and a phone shows them in the run row (stage 4).
      if ((result.trace || lang !== "python") && !chartView && file.id === editors.activeId) void ensureChart().then((v) => v.prepareSteps(), () => {});
      // A file deleted during the run takes its errors with it; a renamed one keeps them under its
      // new name (endBuild stores a closed file's results under the path the tool saw).
      const marks =[...result.diagnostics, ...callSiteMarks(result.diagnostics)].filter((d) => !(d.path && moves.get(d.path) === null));
      ed.endBuild(ticket, marks);
      for (const [from, to] of moves) if (to !== null) ed.movePending(from, to);
      // The run's first error: the editor head's jump (when it is in another file) and the header's
      // lifted exception.
      const failed = FAILED.has(result.status);
      const first = failed ? marks.find((d) => d.severity === "error" && d.path) : undefined;
      const firstPath = first?.path ? (moves.get(first.path) ?? first.path) : null;
      runError = first && firstPath
        ? { id: null, path: firstPath, severity: "error", message: first.message, source: first.source, channel: "build", line: first.line, heuristic: Boolean(first.heuristic) }
        : null;
      runErrorCode = first?.code;
      renderJump();
      if (result.status === "error" || result.status === "build-failed" || result.status === "crashed") revealRunProblem(ed, file.id);
      if (lang === "python") {
        // The run reported this file's errors itself; the idle check's copies would be duplicates.
        ed.endBuild(ed.beginBuild(ids, { channel: "check", paths }), []);
      } else if (result.status === "build-failed") {
        // The compiler's messages, as it would print them (the Problems list has them as links).
        for (const d of result.diagnostics.slice(0, 50)) output.write(d.severity === "error" ? "stderr" : "stdout", `${diagnosticLine(d)}\n`);
      } else {
        const warnings = result.diagnostics.filter((d) => d.severity === "warning").length;
        if (warnings) output.note(`The build had ${plural(warnings, "warning")}: see Problems, or the marks in the code.`, "warning");
      }
      // A run with steps whose instrumented build failed ran plain: one plain sentence, and the reason
      // kept on the stepper's element for a bug report (it may name code the student didn't write).
      if (result.stepsUnavailable) {
        L.runSteps.dataset.stepsUnavailable = result.stepsUnavailable;
        output.note("Steps aren't available for this program, so it ran without them.");
      }
      if (result.skipped?.length) {
        const names = result.skipped.map(nameOf);
        output.note(names.length === 1
          ? `Skipped ${names[0]}: it has its own main(), so it is a separate program.`
          : `Skipped ${listNames(names)}: they have their own main(), so they are separate programs.`);
      }
      // A built program the left-out files didn't stop: say which (a failed build's message says it).
      if (result.leftOut?.length && result.status !== "build-failed") {
        output.note(`${leftOutWords(result.leftOut)} ${nameOf(file.path)} doesn't include ${result.leftOut.length === 1 ? "it" : "them"}, so it ran without ${result.leftOut.length === 1 ? "it" : "them"}: see Problems.`, "warning");
      }
      if (result.message) output.note(result.message, result.status === "ok" ? "info" : "warning");
      // A failed build wrote a line per compiler error: the danger line in the log is the lifted
      // (first) error's own line, not the last one (review B, 2026-10-18).
      output.finish(result, first && runError ? liftError(runError, first.code) : null, result.status === "build-failed" && first ? diagnosticLine(first) : undefined);
      // The help explains the lifted error, or an error of the whole program (a crash) when no
      // error has a place; a run stopped at a limit gets the limit's help (B13).
      showRunHelp(failed ? (first ?? marks.find((d) => d.severity === "error")) : undefined);
      if (result.status === "timeout" || result.status === "output-limit") showLimitHelp(result.status, { seconds: current.timeLimitS, chars: runLimits(current).outputCap });
      // A file without main() whose folder has a program: offer to run that one (B13).
      const program = mainToOffer(result);
      if (program) output.offerMain({ path: program, run: () => void runOffered(program) });
      finishedRun(file.path, failed, moves, given);
      const ranAs = moves.get(file.path) ?? file.path;
      lastRuns.set(
        ranAs,
        result.status !== "ok"
          ? `The last run of ${shown(nameOf(ranAs))} didn't finish without an error, so it can't be a case. Run it again first.`
          : !printedAll
            ? `The last run of ${shown(nameOf(ranAs))} printed more than ${MAX_CASE_TEXT.toLocaleString("en")} characters, too much for a case.`
            : { input: given.stdin + typed.join(""), args: args.shown, output: printed },
      );
      checksView?.lastRunChanged();
      announcer.say(announcement(result, summary, file.path, current.timeLimitS));
      void saveWritten(result.written, parentOf(file.path));
    } catch (e) {
      noteRun(file.id, "", undefined); // no run, no path: the chart drops the last one's
      ed.cancelBuild(ticket);
      output.fail(errorText(e));
      finishedRun(file.path, true, moves, given);
      announcer.say(`Couldn't run: ${errorText(e)}`);
    } finally {
      setRunning("idle");
      // A counter tests (and anything else) can wait on: one more finished run.
      root.dataset.runs = String(Number(root.dataset.runs ?? 0) + 1);
    }
  }

  /**
   * After a failed run, the file that ran shows the line that needs attention: the cursor goes
   * to its first error, or else to the call that led to an error in
   * another file, and that line scrolls into view. Focus stays where it is (the console, the field).
   */
  function revealRunProblem(ed: EditorManager, id: FileId) {
    if (ed.activeId !== id) return;
    const rows = ed.problems().filter((p) => p.id === id && p.channel === "build" && p.from !== undefined);
    const row = rows.find((p) => p.severity === "error") ?? rows.find((p) => p.severity === "info");
    if (row?.from === undefined) return;
    ed.apply(id, { selection: { anchor: row.from }, scrollIntoView: true });
    schedulePosition();
  }

  /**
   * New code a run wrote (a .py, .c, .cpp or header file), held until the student keeps it: later
   * builds would use it, and the run may be someone else's program from a code link (owner, 0.18.0,
   * 2026-10-30: "Ask first"). A pinned notice asks; dismissing it, or the next run, leaves it out.
   */
  const HELD_KEY = "written-code";
  let held: WorkspaceFile[] | null = null;
  function holdWritten(files: WorkspaceFile[]) {
    held = files;
    // Every file is named before Keep: a short list, or all of them in Output (never "and N more").
    const all = listNames(files.map((f) => f.path), Infinity);
    const one = files.length === 1;
    const names = files.length <= 3 ? all : `${plural(files.length, "code file")} (listed in Output)`;
    output.note(`The program wrote ${all}. Code a program writes is added to your files only if you keep it: see the question at the bottom.`, "warning");
    notice.show(`The program wrote ${names}, code that later runs would build. Keep ${one ? "it" : "them"} in your files?`, {
      tone: "warning",
      action: { label: one ? "Keep it" : "Keep them", run: () => void keepHeld() },
      pin: { key: HELD_KEY, onDismiss: () => discardHeld("dismissed") },
    });
  }
  async function keepHeld() {
    const files = held;
    held = null;
    notice.unpin(HELD_KEY);
    if (!files) return;
    if (!canWrite()) return void notice.show(readOnlyText(), { tone: "info" });
    await saveChanges(files.map((file) => ({ file, target: file.path, replace: false })));
  }
  function discardHeld(why: "dismissed" | "next-run") {
    if (!held) return;
    const names = listNames(held.map((f) => f.path));
    held = null;
    if (why === "next-run") notice.unpin(HELD_KEY);
    output.note(`${names} ${why === "next-run" ? "from the last run was" : "was"} left out of your files.`, "warning");
  }

  /** Saves files a run wrote (created, or saved over a file that isn't code), and says which. */
  async function saveChanges(saving: { file: WorkspaceFile; target: WsPath; replace: boolean }[]) {
    if (!saving.length) return;
    // Unsaved typing reaches storage first, so the program's text replaces a saved file, never typing.
    await saves.flushAll();
    const saved: WsPath[] = [];
    for (const c of saving) {
      try {
        if (c.replace) await store.saveFile(ws, c.target, c.file.text);
        else await store.createFile(ws, c.target, c.file.text);
        const id = editors.idForPath(c.target);
        if (id) replaceText(id, c.file.text);
        saved.push(c.target);
      } catch (e) {
        output.note(`${c.target} wasn't saved: ${storageMessage(e)}`, "warning");
      }
    }
    await refreshTree();
    if (saved.length) {
      output.note(`Saved ${listNames(saved)} to your files.`);
      announcer.say(`The program saved ${plural(saved.length, "file")} to your files.`);
    }
  }

  /**
   * Files the program wrote land in the workspace like on a disk: new files are created and changed
   * ones saved, with a line in Output instead of a question. The exceptions are code: a program that
   * wrote over a .py, .c, .cpp or header file is not saved over the code the user typed, and new code
   * it wrote waits for the student to keep it (holdWritten). Only files inside the program's own
   * folder count (C and C++ only see that folder; Python sees every file but runs in its folder), so
   * a program from a shared folder can't change files in the student's other folders.
   */
  async function saveWritten(all: WorkspaceFile[] | undefined, folder: WsPath | "") {
    if (!all?.length) return;
    const written = all.filter((f) => isInside(f.path, folder));
    const outside = all.filter((f) => !written.includes(f));
    if (outside.length) output.note(`${listNames(outside.map((f) => f.path), Infinity)} ${outside.length === 1 ? "is" : "are"} outside ${folder}, the program's folder, so ${outside.length === 1 ? "it wasn't" : "they weren't"} saved to your files.`, "warning");
    if (!written.length) return;
    if (!canWrite()) {
      output.note(`This tab is read-only, so ${listNames(written.map((f) => f.path))} wasn't saved to your files.`, "warning");
      return;
    }
    const byKey = new Map<string, WorkspaceFile>();
    for (const f of written) byKey.set(foldKey(f.path), f);
    const current = new Map((await store.loadTree(ws)).map((e) => [foldKey(e.path), e]));
    const changes: { file: WorkspaceFile; target: WsPath; replace: boolean }[] = [];
    for (const [key, file] of byKey) {
      const existing = current.get(key);
      if (existing?.opaque || existing?.kind === "dir") continue;
      if (existing) {
        const text = await store.readFile(ws, existing.path).catch(() => null);
        if (text === file.text) continue;
      }
      changes.push({ file, target: existing?.path ?? file.path, replace: Boolean(existing) });
    }
    const isCode = (path: string) => Boolean(detectLanguage(nameOf(path))) || isHeader(nameOf(path));
    const kept = changes.filter((c) => c.replace && isCode(c.target));
    const fresh = changes.filter((c) => !c.replace && isCode(c.target));
    const saving = changes.filter((c) => !kept.includes(c) && !fresh.includes(c));
    if (kept.length) output.note(`The program wrote over ${listNames(kept.map((c) => c.target))}. Your code was kept, not replaced.`, "warning");
    await saveChanges(saving);
    if (fresh.length) holdWritten(fresh.map((c) => ({ path: c.target, text: c.file.text })));
  }

  // C/C++ download (in Output while a C or C++ file is open). Like Python's, it starts by itself the
  // first time a C or C++ file is open and the pack is missing (owner, 2026-11-17); the button is
  // there for a download that stopped (Try again) and for a page that was offline at that moment.
  let packShown = false;
  let packStartedByItself = false;
  output.onPackDownload = () => {
    runtimes.cppRunner?.download();
    // The service worker keeps the app (and, in WebKit, the pack's cache) for offline use: main.ts.
    document.dispatchEvent(new CustomEvent("codeeditor:offline-wanted"));
    // "The button is in the Output panel" has been followed: the offer now shows the progress.
    clearPackNotice();
    renderPack();
  };
  function renderPack() {
    const file = fileOf(editors.activeId);
    const lang = file ? detectLanguage(file.path)?.id : null;
    const runner = runtimes.cppRunner;
    const cpp = runner && (runner.state === "absent" || runner.state === "downloading") ? runner : null;
    // Only once the pack is in (or the runner isn't there yet) may a later offer open the panel again.
    if (!cpp) packShown = false;
    if (!cpp || (lang !== "c" && lang !== "cpp")) return output.showPack({ state: "hidden", loaded: 0, total: 0 });
    // Once per page: a download that failed waits for Try again, so a bad network isn't hit in a loop.
    // Offline, nothing can arrive: the offer stays for when the connection is back.
    if (cpp.state === "absent" && !cpp.error && !packStartedByItself && navigator.onLine) {
      packStartedByItself = true;
      // After this render: download() reports its new state, which renders the offer again.
      queueMicrotask(() => output.onPackDownload?.());
    }
    // The offer is something to act on before any run: a collapsed panel opens to show it, once per
    // offer rather than on every visit to a C file, so a panel the user collapsed again stays so
    // (review B, 2026-10-18).
    if (!packShown) L.expandPanel();
    packShown = true;
    output.showPack({
      state: cpp.state === "downloading" ? "downloading" : cpp.error ? "failed" : "offer",
      loaded: cpp.progress.loaded,
      total: cpp.progress.total,
      error: cpp.error,
      then: runAfterPack !== null && runAfterPack.path === file?.path ? nameOf(runAfterPack.path) : undefined,
    });
  }

  // Panel actions: Restart Python, Clear.
  const restartButton = h("button", { type: "button", class: "btn ghost small", id: "restart-python", title: "Start Python again with a clean state" }, icon("arrow-clockwise"), "Restart Python");
  const clearButton = h("button", { type: "button", class: "btn ghost small", id: "clear-output", title: "Clear the output" }, icon("eraser"), h("span", { class: "label-wide" }, "Clear"));
  clearButton.setAttribute("aria-label", "Clear the output");
  function restartPython() {
    runtimes.restartPython();
    announcer.say("Restarting Python.");
    notice.show("Python is starting again with a clean state.", { tone: "info" });
  }
  restartButton.addEventListener("click", restartPython);
  clearButton.addEventListener("click", () => output.clear());
  // Maximise / restore the panel: resizing without dragging (WCAG 2.2 SC 2.5.7). Desktop only;
  // below 900 px Output fills the screen anyway. It sizes the console under the code through its
  // splitter, and restores the size it had.
  const panelSize = L.splitters.panel;
  let restoreTo: number | null = null;
  const maxButton = h("button", { type: "button", class: "icon-btn small panel-max", id: "panel-max", "aria-pressed": "false" });
  const renderMax = () => {
    const on = panelSize.value >= panelSize.max();
    maxButton.setAttribute("aria-pressed", String(on));
    maxButton.setAttribute("aria-label", "Maximise the panel");
    maxButton.title = on ? "Restore the panel's size" : "Maximise the panel";
    maxButton.replaceChildren(icon(on ? "corners-in" : "corners-out"));
  };
  maxButton.addEventListener("click", () => {
    const back = restoreTo ?? panelSize.initial;
    if (panelSize.value >= panelSize.max()) panelSize.set(back < panelSize.max() ? back : panelSize.initial);
    else {
      restoreTo = panelSize.value;
      panelSize.set(panelSize.max());
    }
    L.expandPanel();
    renderMax();
  });
  for (const type of ["keyup", "pointerup", "dblclick"]) panelSize.element.addEventListener(type, renderMax);
  renderMax();
  // Input (text given to the program first) opens its box above the log, so it shows Output; the
  // caret goes into the box it opened (it sat four Tab stops past the toggle: review B, 2026-10-18).
  // OutputView's own listener, added first, has opened or closed the box by now.
  output.inputToggle.addEventListener("click", () => {
    L.showPanelTab("output");
    if (output.inputToggle.getAttribute("aria-expanded") === "true") output.stdin.focus();
  });
  output.argsButton.addEventListener("click", () => L.showPanelTab("output"));
  // From 1100 px (Workbench) Input and Arguments sit in the run strip after Run; under it Input
  // stays in the console's bar and Arguments isn't needed (the Input box holds the field).
  L.panelActions.append(restartButton, clearButton);
  L.panelHeadTools.append(maxButton);
  const placeRunTools = () => {
    if (L.chartOnBoard()) L.runTools.append(output.inputToggle, output.argsButton);
    else {
      L.panelActions.prepend(output.inputToggle);
      output.argsButton.remove();
    }
  };
  placeRunTools();
  L.onWideChange(placeRunTools);

  // ---------------------------------------------------------------- the Flowchart view
  // Nothing of it loads on the first visit: its chunk (view, layout, renderer) the first time the
  // Flowchart tab or phone view opens, the worker and the grammars when it first draws.
  const chartHost: ChartHost = {
    file: () => {
      const id = editors.activeId;
      const file = fileOf(id);
      const text = id ? editors.text(id) : null;
      return id && file && text !== null ? { id, path: file.path, text } : null;
    },
    select: (id, from, to, focus) => {
      const state = editors.state(id);
      if (!state) return;
      const line = (n: number) => state.doc.line(Math.min(Math.max(1, n), state.doc.lines));
      manager?.reveal(id, line(from).from, line(to).to, focus);
    },
    caretLine: () => {
      const id = editors.activeId;
      const state = id ? editors.state(id) : null;
      return state ? state.doc.lineAt(state.selection.main.head).number : null;
    },
    showCode: () => {
      if (L.narrow()) L.showView("code");
    },
    // Only the open file's steps: a draw that finishes after a switch has nothing to show.
    steps: (shown) => {
      if (shown === null || shown.fileId === editors.activeId) stepper.show(shown);
    },
  };
  let loadingChart: Promise<FlowchartView> | null = null;
  function ensureChart(): Promise<FlowchartView> {
    loadingChart ??= import("./flowchart-view").then(
      ({ createFlowchartView }) => (chartView = createFlowchartView(L.flowchartPanel, chartHost)),
      (e: unknown) => {
        // A failed chunk can stay failed for this page (WebKit): the words say to reload.
        L.flowchartPanel.replaceChildren(h("p", { class: "fc-load-error", role: "status" }, "Couldn't load the flowchart view. Check the connection, then reload the page."));
        loadingChart = null;
        throw e;
      },
    );
    return loadingChart;
  }
  L.onChartVisibleChange((visible) => {
    if (visible) void ensureChart().then((v) => v.setVisible(L.chartVisible()), () => {});
    else chartView?.setVisible(false);
  });

  // ---------------------------------------------------------------- the Checks view
  // Practice checks for the open file (src/ui/checks-view.ts): a lazy chunk, loaded the first time
  // the console's Checks tab opens. The cases are an ordinary file beside the program.
  /** Waits (up to 10 s) for the C/C++ compiler worker to say whether the pack is installed. */
  async function packChecked(cpp: { state: string; subscribe(fn: (s: string) => void): () => void }) {
    if (cpp.state !== "checking") return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, 10_000);
      const off = cpp.subscribe((s) => {
        if (s !== "checking") done();
      });
      function done() {
        clearTimeout(timer);
        off();
        resolve();
      }
    });
  }

  /**
   * Runs the open file once per case (Run checks): the same runner, limits and build settings as
   * Run, Run itself becoming Stop for the whole batch. The program gets each case's input and then
   * end of input (a check never waits for typing); what it prints is collected per case.
   */
  async function runChecks(
    path: WsPath,
    inputs: RunInput[],
    each: (index: number, run: { result: RunResult; stdout: string; stderr: string }) => boolean | void,
    phase: (phase: RunPhase) => void,
  ): Promise<{ refused: string } | { early: RunResult | null }> {
    if (runPressed) return { refused: "A program is running. Let it finish or stop it, then run the checks." };
    const file = fileOf(editors.activeId);
    if (!file || file.path !== path) return { refused: "Open the file again, then run its checks." };
    const lang = detectLanguage(path)?.id;
    if (!lang) return { refused: `${shown(nameOf(path))} isn't a Python, C or C++ file, so it can't run.` };
    if (runtimeOf(lang) === "cpp") {
      const cpp = (await runtimes.loadCpp()).runner;
      await packChecked(cpp);
      if (cpp.state === "absent" || cpp.state === "downloading") {
        renderPack();
        return { refused: cpp.state === "absent" ? PACK_NOTICE : "The C/C++ download is still running. Run the checks when it finishes." };
      }
    }
    if (runPressed) return { refused: "A program is running. Let it finish or stop it, then run the checks." };
    runPressed = performance.now();
    stopAsked = false;
    setRunning("running");
    try {
      await saves.flushAll();
      const files = await store.loadRunFiles(ws, lang === "python" ? "" : parentOf(path));
      if (stopAsked) return { refused: "Stopped before the checks started." };
      // The code as it stands in the editor (saved by now in a tab that can write).
      const byPath = new Map(files.map((f) => [f.path, f]));
      for (const f of open) {
        const text = editors.has(f.id) ? editors.text(f.id) : null;
        if (text !== null && (byPath.has(f.path) || f.path === path)) byPath.set(f.path, { path: f.path, text });
      }
      let stdout = "";
      let stderr = "";
      const current = settings.get();
      const early = await runtimes.runEach(
        { lang, entry: path, files: [...byPath.values()], stdin: "", args: [], limits: runLimits(current), build: buildOptions(current) },
        inputs,
        {
          onOutput: (stream, text) => {
            if (stream === "stdout") stdout += text;
            else if (stderr.length < 64 * 1024) stderr += text;
          },
          onPhase: (p) => phase(p),
          // A case's input is all it gets: more reading is end of input.
          onInputRequest: () => runtimes.provideInput(null),
        },
        (index, result) => {
          const verdict = each(index, { result, stdout, stderr });
          stdout = "";
          stderr = "";
          return verdict;
        },
      );
      return { early };
    } catch (e) {
      return { refused: `Couldn't run the checks: ${storageMessage(e)}` };
    } finally {
      runPressed = 0;
      stopAsked = false;
      setRunning("idle");
    }
  }

  const checksHost: ChecksHost = {
    file: () => {
      const file = fileOf(editors.activeId);
      return file ? { path: file.path, runnable: Boolean(detectLanguage(file.path)) } : null;
    },
    canWrite,
    explainReadOnly: () => void explainReadOnly(),
    read: async (path) => {
      const p = casesPathFor(path);
      try {
        const entry = await store.getEntry(ws, p);
        if (!entry) return { missing: true };
        if (entry.kind !== "file" || entry.opaque) return { error: "it isn't a text file ExecFlow can read." };
        return { text: await store.readFile(ws, p) };
      } catch (e) {
        return { error: storageMessage(e) };
      }
    },
    write: async (path, text, expect) => {
      if (!canWrite()) return readOnlyText();
      const p = casesPathFor(path);
      await saves.flushAll();
      try {
        if (expect === null) await store.createFile(ws, p, text);
        else await store.saveFile(ws, p, text, { expect });
      } catch (e) {
        if (e instanceof StorageError && (e.code === "changed" || e.code === "exists")) {
          return `${shown(nameOf(p))} changed since the checks were read, so nothing was saved. Look at the cases again, then try again.`;
        }
        return `${shown(nameOf(p))} wasn't saved: ${storageMessage(e)}`;
      }
      const id = editors.idForPath(p);
      if (id) replaceText(id, text);
      await refreshTree();
      return null;
    },
    run: runChecks,
    stop: () => stopRun(),
    lastRun: (path) => lastRuns.get(path) ?? `Run ${shown(nameOf(path))} first: a run that ends without an error can be saved as a case, with the input it read and the output it printed.`,
    confirm: (title, body, confirm) => confirmDialog({ title, body, confirm, danger: true }),
    openFile: (path) => void openFile(path, { focus: true }),
    notice: (words) => notice.show(words, { tone: "info" }),
    say: (words) => announcer.say(words),
  };
  let checksView: ChecksView | null = null;
  let loadingChecks: Promise<ChecksView> | null = null;
  function ensureChecks(): Promise<ChecksView> {
    loadingChecks ??= import("./checks-view").then(
      ({ createChecksView }) => {
        checksView = createChecksView(checksHost);
        L.checksPanel.replaceChildren(checksView.element);
        return checksView;
      },
      (e: unknown) => {
        L.checksPanel.replaceChildren(h("p", { class: "panel-empty", role: "status" }, "Couldn't load the checks. Check the connection, then reload the page."));
        loadingChecks = null;
        throw e;
      },
    );
    return loadingChecks;
  }
  L.onPanelTabChange((tab) => {
    if (tab !== "checks") return;
    if (checksView) checksView.refresh();
    else void ensureChecks().catch(() => {});
  });
  store.onChange((e) => {
    if (e.ws === ws && e.paths.length && e.reason !== "sha" && e.reason !== "ui") checksView?.changed(e.paths);
  });

  // ---------------------------------------------------------------- the Python console
  // Developer profile only (src/ui/console-view.ts): a lazy chunk, loaded the first time its tab
  // opens. Its interpreter is its own worker, so Run and the editor's checks never see its names.
  const consoleHost: ConsoleHost = {
    pythonFile: () => {
      const path = fileOf(editors.activeId)?.path ?? null;
      return path && detectLanguage(path)?.id === "python" ? path : null;
    },
    runFiles: async (path) => {
      try {
        await saves.flushAll();
        const files = await store.loadRunFiles(ws, "");
        // The code as it stands in the editor, as Run takes it.
        const byPath = new Map(files.map((f) => [f.path, f]));
        for (const f of open) {
          const text = editors.has(f.id) ? editors.text(f.id) : null;
          if (text !== null && (byPath.has(f.path) || f.path === path)) byPath.set(f.path, { path: f.path, text });
        }
        return [...byPath.values()];
      } catch (e) {
        return `Couldn't read the files: ${storageMessage(e)}`;
      }
    },
    limits: () => ({ ...runLimits(settings.get()), seconds: settings.get().timeLimitS }),
  };
  let consoleView: ConsoleView | null = null;
  let loadingConsole: Promise<ConsoleView> | null = null;
  function ensureConsole(): Promise<ConsoleView> {
    loadingConsole ??= import("./console-view").then(
      ({ createConsoleView }) => {
        consoleView = createConsoleView(consoleHost);
        L.consolePanel.replaceChildren(consoleView.element);
        return consoleView;
      },
      (e: unknown) => {
        L.consolePanel.replaceChildren(h("p", { class: "panel-empty", role: "status" }, "Couldn't load the console. Check the connection, then reload the page."));
        loadingConsole = null;
        throw e;
      },
    );
    return loadingConsole;
  }
  L.onPanelTabChange((tab) => {
    if (tab !== "console") return;
    if (consoleView) consoleView.refresh();
    else void ensureConsole().catch(() => {});
  });
  /** The palette's "Open the Python console": its tab (the whole console on phones), the caret in its input. */
  function openPythonConsole() {
    if (!developerTools(settings.get())) return;
    if (L.narrow()) L.showView("console");
    L.showPanelTab("console");
    void ensureConsole().then((view) => view.focus(), () => {});
  }
  L.setConsoleTab(developerTools(settings.get()));
  settings.onChange((now, before) => {
    if (developerTools(now) === developerTools(before)) return;
    L.setConsoleTab(developerTools(now));
    // A Learner has no console: its session ends (its names go with it).
    if (!developerTools(now)) consoleView?.close();
  });

  // ---------------------------------------------------------------- the split editor (Developer profile)
  // Two panes side by side (split-view.ts, a lazy chunk a Learner never fetches): the palette's
  // "Split editor", "Close split" and "Move focus to the other side", and Split in the code board's
  // head from 1100 px. The pane with the focus is the editor, so "the open file" is its file.
  L.shareButton.parentElement?.querySelector("#focus-code")?.before(splitButton);
  let splitChunk: Promise<typeof import("./split-view")> | null = null;
  function renderSplitButton() {
    splitButton.hidden = !developerTools(settings.get()) || editors.activeId === null;
    splitButton.setAttribute("aria-pressed", String(splitView !== null));
    splitButton.title = splitView ? "Close the split editor" : "Split the editor: two panes side by side";
  }
  /** Why the editor can't split now, or null. */
  function splitWhy(): string | null {
    if (!developerTools(settings.get())) return "The split editor is part of the Developer profile (Settings).";
    if (!manager || editors.activeId === null) return "Open a file to split the editor.";
    return splitBlocked(L.narrow(), L.editorHost.clientWidth);
  }
  function openSplit() {
    if (splitView) return manager?.host.focus();
    const why = splitWhy();
    if (why) return notice.show(why, { tone: "info" });
    splitChunk ??= import("./split-view");
    splitChunk.then(
      (m) => {
        // Checked again once the chunk is here: the window, the profile or the file may have changed.
        if (splitView || splitWhy() || !manager) return;
        const mgr = manager;
        splitView = m.openSplitView({
          host: L.editorHost,
          manager: mgr,
          nameOf: (id) => nameOf(mgr.path(id) ?? ""),
          isDirty: (id) => mgr.isDirty(id),
          describedBy: "editor-help",
          // Not inside the editor's own close: the split closes once that has finished.
          lost: (why) => queueMicrotask(() => closeSplit(why === "narrow" ? "The split editor closed: the code area is too narrow for two panes." : null)),
          moved: () => renderSplitButton(),
        });
        renderSplitButton();
        announcer.say("Editor split. The right pane shows the same file; the left pane is editing.");
      },
      (e: unknown) => {
        splitChunk = null;
        notice.show(`The split editor couldn't open: ${errorText(e)}`);
      },
    );
  }
  /** Ends the split; the file being edited stays. `why`: the notice that says why it closed by itself. */
  function closeSplit(why: string | null = null) {
    const view = splitView;
    if (!view) return;
    splitView = null;
    view.close();
    renderSplitButton();
    if (why) notice.show(why, { tone: "info" });
    else announcer.say("Split editor closed.");
  }
  function focusOtherPane() {
    if (!splitView) return notice.show("The editor isn't split. Choose Split editor first.", { tone: "info" });
    splitView.focusOther();
  }
  splitButton.addEventListener("click", () => (splitView ? closeSplit() : openSplit()));
  renderSplitButton();
  settings.onChange((now, before) => {
    if (developerTools(now) === developerTools(before)) return;
    if (!developerTools(now)) closeSplit();
    renderSplitButton();
  });
  L.onNarrowChange((narrow) => {
    if (narrow) closeSplit("The split editor closed: the window is too narrow for two panes.");
  });

  /** The file list's width in steps, from the More file actions menu (no dragging needed). Only
   * where the list is a column with a splitter: not on a phone, and not from 1100 px, where it is
   * the fixed-width Files popover (Flow Board S2). */
  const WIDTH_STEP = 64;
  function widthItems(): MenuItem[] {
    if (L.narrow() || L.chartOnBoard()) return [];
    const side = L.splitters.sidebar;
    const items: MenuItem[] = [];
    if (side.value < side.max()) items.push({ label: "Wider file list", icon: "corners-out", run: () => side.set(side.value + WIDTH_STEP) });
    if (side.value > side.min) items.push({ label: "Narrower file list", icon: "corners-in", run: () => side.set(side.value - WIDTH_STEP) });
    if (items.length) items[0].group = { caption: "File list" };
    return items;
  }

  // ---------------------------------------------------------------- status bar
  const RUNTIME_WORDS: Record<string, string> = {
    "python:idle": "Python starts on first run",
    "python:booting": "Starting Python",
    "python:ready": "Python ready",
    "python:running": "Python running",
    "python:failed": "Python couldn't start",
    "cpp:not-loaded": "C/C++ loading",
    "cpp:checking": "Checking for C/C++",
    "cpp:absent": "C/C++ needs a one-time download",
    "cpp:downloading": "Downloading C/C++",
    "cpp:idle": "C/C++ starts on first run",
    "cpp:booting": "Starting the C/C++ compiler",
    "cpp:ready": "C/C++ ready",
    "cpp:running": "C/C++ running",
    "cpp:failed": "C/C++ couldn't start",
    // 0.17.0: no C++ exception instructions in this browser's WebAssembly (runner/wasm-features.ts).
    "cpp:unsupported": "C/C++ needs a newer browser",
  };
  function renderStatus() {
    const file = fileOf(editors.activeId);
    const lang = file ? detectLanguage(file.path) : null;
    L.status.lang.textContent = file ? (lang?.label ?? (isHeader(file.path) ? "C/C++ header" : "Plain text")) : "";
    L.status.lang.hidden = !file;
    root.dataset.runnable = String(Boolean(lang));
    const kind: RuntimeKind | null = lang ? runtimeOf(lang.id) : null;
    const el = L.status.runtime;
    el.hidden = !kind;
    restartButton.hidden = kind !== "python" && runtimes.state("python") === "idle";
    if (kind) {
      const state = runtimes.state(kind);
      el.dataset.runtime = kind;
      el.dataset.state = state;
      const failed = state === "failed" || state === "unsupported";
      const busy = state === "booting" || state === "checking" || state === "downloading" || state === "not-loaded" || state === "running";
      let words = RUNTIME_WORDS[`${kind}:${state}`] ?? state;
      if (kind === "cpp" && state === "downloading" && runtimes.cppRunner) {
        const { loaded, total } = runtimes.cppRunner.progress;
        words = `Downloading C/C++ ${total ? Math.floor((loaded / total) * 100) : 0}%`;
      }
      // Python's first start downloads it (B9): said as the C/C++ download is.
      const python = kind === "python" ? runtimes.pythonDownload() : null;
      if (python) words = python.total ? `Downloading Python ${Math.floor((Math.min(python.loaded, python.total) / python.total) * 100)}%` : "Downloading Python";
      // Offline before Python was ever downloaded here: said as C/C++'s missing pack is.
      const needsDownload = state === "absent" || (kind === "python" && state === "failed" && runtimes.pythonNeedsOnline());
      if (needsDownload && kind === "python") words = "Python needs a one-time download";
      el.replaceChildren(icon(needsDownload ? "download-simple" : failed ? "x-circle" : busy ? "arrow-clockwise" : "check-circle"), h("span", null, words));
      // The top bar shortens or hides the words when it is narrow (app.css): the tooltip keeps them.
      el.title = words;
    }
    renderPack();
  }
  runtimes.onChange(() => {
    // The download offer goes once the pack is in: focus inside it moves to Run (whose press it
    // stood for), never to the page.
    const packFocus = output.packHasFocus();
    renderStatus();
    if (packFocus && output.packHidden && isShown(L.runButton)) L.runButton.focus();
    runIfPackArrived();
    const file = fileOf(editors.activeId);
    if (file && runtimes.state("python") === "ready" && detectLanguage(file.path)?.id === "python") scheduleCheck(file.id);
  });

  /**
   * The status bar's Ln/Col for the active file's state (hidden with no file). While typing it is
   * written from the editor's own update (onSelectionChange), so it is painted in the editor's
   * frame: from keyup and selectionchange through requestAnimationFrame it was a second full-page
   * frame for every key (speed profile, 2026-10-19; putting those listeners back costs about 20%
   * more rendering per key at 4x CPU slowdown, measured 2026-10-20). Every cursor move in the
   * editor is a transaction, so that hook sees them all; a text replaced from outside (a pull, an
   * import, a program's file) calls it too (EditorManager.replaceContent); a file switch comes
   * through schedulePosition.
   */
  function showPosition(state: EditorState | null) {
    L.status.pos.hidden = !state;
    if (!state) return;
    const { line, col } = toLineCol(state.doc, state.selection.main.head);
    L.status.pos.textContent = `Ln ${line}, Col ${col}`;
  }
  let positionFrame = 0;
  function schedulePosition() {
    positionFrame ||= requestAnimationFrame(() => {
      positionFrame = 0;
      const id = editors.activeId;
      showPosition(id ? editors.state(id) : null);
    });
  }

  let syncCountTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleSyncCount() {
    clearTimeout(syncCountTimer);
    syncCountTimer = setTimeout(() => void refreshSyncCount(), 800);
  }
  /**
   * The unsynced count on the top bar's sync status (data-unsynced), the one place sync and save
   * state are shown: "0" while not connected (everything is saved on this computer, which its name
   * and tooltip say). The sync screens set the same attribute from the same counts once they load.
   */
  let unsynced = "0";
  async function refreshSyncCount() {
    try {
      const rec = await store.getWorkspace(ws);
      if (!rec?.remote) unsynced = "0";
      else {
        const stats = await store.workspaceStats(ws);
        // New files count too: storage reports them as "added", apart from "changed".
        unsynced = String(stats.changed + stats.added + stats.deleted);
      }
    } catch (e) {
      // Another tab cleared the storage: this tab already says so and offers Reload, and every
      // caller starts this without waiting, so a closed connection ends here instead of unhandled.
      if (isClosedError(e)) return;
      throw e;
    }
    const status = L.syncSlot.querySelector<HTMLElement>("#sync-status");
    if (status) status.dataset.unsynced = unsynced;
  }

  // ---------------------------------------------------------------- read-only tabs
  const REASON_TEXT: Record<ReadOnlyReason, string> = {
    "other-tab": "This workspace is open for editing in another tab. You can read and run code here.",
    "handed-over": "Editing moved to another tab. You can read and run code here.",
    stolen: "Another tab took over editing. You can read and run code here.",
    paused: "This tab was paused by the browser.",
    closed: "This tab stopped editing.",
    "no-locks": "This browser can't keep tabs in step, so this tab is read-only.",
  };
  let wasWriter = false;
  /** Set once start-up has restored the tabs (a role change before that needs no reload). */
  let started = false;
  function applyRole() {
    const writer = tab?.role === "writer";
    editors.setReadOnly(!writer);
    tree.readOnly = !writer;
    root.dataset.role = tab?.role ?? "starting";
    L.banner.hidden = writer || tab?.role === "starting";
    L.bannerText.textContent = tab?.reason ? REASON_TEXT[tab.reason] : "";
    L.bannerButton.hidden = tab?.reason === "no-locks";
    // Becoming the writer: another tab may have changed files meanwhile.
    if (started && writer && !wasWriter) void reloadFromStorage("tab").then(() => recoverTyping());
    wasWriter = writer;
    // The Checks tab's Add, Edit and Delete follow whether this tab can write.
    checksView?.refresh();
  }
  L.bannerButton.addEventListener("click", async () => {
    L.bannerButton.disabled = true;
    try {
      await tab?.requestEdit();
    } finally {
      L.bannerButton.disabled = false;
    }
    if (tab?.role === "writer") {
      announcer.say("You can edit in this tab now.");
      focusEditor();
    }
  });

  /**
   * Re-reads the tree and every open file (another tab or a sync changed them). Clean files take the
   * stored text. A file with unsaved typing whose stored text changed underneath keeps both versions
   * (keepBoth); one whose stored text is unchanged is left alone (`kept`: it saves as usual).
   */
  async function reloadFromStorage(cause: "tab" | "sync"): Promise<{ kept: WsPath[]; copies: { path: WsPath; copy: WsPath }[] }> {
    const before = new Set(entries.map((e) => e.path));
    await refreshTree();
    // Any stored file may have changed: the names index reads again what it needs.
    manager?.indexChanged();
    const kept: WsPath[] = [];
    const copies: { path: WsPath; copy: WsPath }[] = [];
    const files = entries.filter((e) => e.kind === "file" && !e.opaque);
    const known = new Set(files.map((e) => e.path));
    // Files that appeared since the last read: where an open file went if another tab renamed it.
    // (A sync reports its own deletions: its report names the tabs it closed.)
    const arrived = cause === "tab" ? files.filter((e) => !before.has(e.path) && !open.some((f) => f.path === e.path)) : [];
    for (const file of [...open]) {
      if (!known.has(file.path)) {
        if (editors.isDirty(file.id)) {
          kept.push(file.path);
          continue;
        }
        const old = file.path;
        const moved = await renamedTo(file.id, arrived);
        if (moved) {
          file.path = moved;
          if (editors.has(file.id)) editors.rename(file.id, moved);
          arrived.splice(arrived.findIndex((e) => e.path === moved), 1);
          followError(old, moved);
          notice.show(`${nameOf(old)} was renamed to ${nameOf(moved)} in another tab.`, { tone: "info" });
          continue;
        }
        editors.close(file.id, { force: true, next: null });
        based.delete(file.id);
        open.splice(open.indexOf(file), 1);
        followError(old, null);
        if (cause === "tab") notice.show(`${nameOf(old)} is no longer in the workspace (renamed or deleted in another tab), so its tab closed.`, { tone: "info" });
        continue;
      }
      if (!editors.has(file.id)) continue;
      const text = await store.readFile(ws, file.path).catch(() => null);
      if (text === null) continue;
      if (editors.isDirty(file.id)) {
        if (based.has(file.id) && text !== based.get(file.id)) {
          // The save finds the changed text and keeps both versions.
          copiesMade.delete(file.id);
          await saves.save(file.id);
          const made = copiesMade.get(file.id);
          copiesMade.delete(file.id);
          if (made) copies.push(made);
          else kept.push(file.path);
        } else kept.push(file.path);
        continue;
      }
      if (text !== editors.text(file.id)) replaceText(file.id, text);
      else based.set(file.id, text);
    }
    if (editors.activeId === null && open.length) await activate(open[0].id);
    renderTabs();
    afterActiveChange();
    persistUi();
    const rev = (await store.getWorkspace(ws))?.rev;
    if (rev !== undefined) tab?.seen(rev);
    scheduleSyncCount();
    return { kept, copies };
  }

  /**
   * Saves typing stashed when the page last went away (stashTyping), if its file still holds the
   * text it was based on; otherwise keeps it as a conflict copy, so a newer version is never lost.
   */
  async function recoverTyping() {
    if (!canWrite()) return;
    const stash = readStash(ws);
    if (!stash.length) return;
    let restored = 0;
    const copies: WsPath[] = [];
    for (const f of stash) {
      const entry = entries.find((e) => e.path === f.path && e.kind === "file" && !e.opaque);
      const stored = entry ? await store.readFile(ws, f.path).catch(() => null) : null;
      if (stored === f.text) continue; // the last save made it after all
      try {
        if (stored !== null && textHash(stored) === f.base) {
          await store.saveFile(ws, f.path, f.text, { expect: stored });
          restored++;
        } else {
          const taken = new Set((await store.loadTree(ws)).map((e) => foldKey(e.path)));
          const copy = conflictName(f.path, new Date(), (p) => taken.has(foldKey(p)));
          await store.createFile(ws, copy, f.text);
          copies.push(copy);
        }
      } catch {
        // Refused (a limit, or the text changed again meanwhile): what is stored stays.
      }
    }
    dropStash(ws);
    if (!restored && !copies.length) return;
    if (started) await reloadFromStorage("tab");
    else await refreshTree();
    if (copies.length) {
      notice.show(`Typing from your last visit is saved as ${listNames(copies.map(nameOf))}: its file changed since, so it wasn't put back into it.`, {
        tone: "warning",
        action: copies.length === 1 ? { label: `Open ${nameOf(copies[0])}`, run: () => void openFile(copies[0], { focus: true }) } : undefined,
      });
    }
  }

  /** The new path of an open, clean file another tab renamed: the one arrived file with its text. */
  async function renamedTo(id: FileId, arrived: readonly EntryMeta[]): Promise<WsPath | null> {
    const text = editors.has(id) ? editors.text(id) : (based.get(id) ?? null);
    if (text === null) return null;
    const matches: WsPath[] = [];
    for (const e of arrived.slice(0, 50)) {
      if ((await store.readFile(ws, e.path).catch(() => null)) === text) matches.push(e.path);
    }
    return matches.length === 1 ? matches[0] : null;
  }

  // ---------------------------------------------------------------- settings, shortcuts, sync
  let sync: SyncHooks = {
    connect() {},
    disconnect() {},
    async syncNow() {},
    syncWithMessage() {},
    onLocalChange() {},
    connected: () => false,
    describe: () => "",
    async signOut() {},
    share() {},
    press() {},
    history() {},
  };
  // Settings (with the theme picker) is its own chunk, fetched the first time it opens.
  let settingsDialog: Promise<{ open(opener?: HTMLElement): void }> | null = null;
  function openSettings(opener: HTMLElement = L.settingsButton) {
    settingsDialog ??= import("./settings-dialog").then(({ createSettingsDialog }) =>
      createSettingsDialog({ settings, db, sync: () => sync, exportWorkspace, signOut: signOutAndClear }),
    );
    settingsDialog.then(
      (dialog) => dialog.open(opener),
      (e: unknown) => {
        settingsDialog = null;
        notice.show(`Settings couldn't open: ${errorText(e)}`);
      },
    );
  }
  // The Shortcuts list is a chunk of its own, built on its first opening (a first visit doesn't need
  // its table; the budget in design.spec), and fetched early on a sign of intent, as the palette is.
  let shortcutsDialog: Promise<{ open(opener?: HTMLElement): void }> | null = null;
  const loadShortcuts = () => (shortcutsDialog ??= import("./shortcuts").then((m) => m.createShortcutsDialog({ vim: () => vimKeysOn(settings.get()) })).catch((e: unknown) => {
    shortcutsDialog = null;
    throw e;
  }));
  const shortcuts = {
    open(opener?: HTMLElement) {
      loadShortcuts().then(
        (dialog) => dialog.open(opener),
        (e: unknown) => notice.show(`The shortcuts list couldn't open: ${errorText(e)}`),
      );
    },
  };
  for (const type of ["pointerover", "focusin"]) {
    L.status.shortcuts.addEventListener(type, () => {
      if (navigator.onLine) void loadShortcuts().catch(() => {});
    }, { once: true });
  }
  L.settingsButton.addEventListener("click", () => openSettings());
  L.status.shortcuts.addEventListener("click", () => shortcuts.open(L.status.shortcuts));
  // The status bar's theme name (1100 px and wider: Workbench): "Theme: Electric Blue", without
  // the "ExecFlow" prefix or "(match device)". Pressed, it opens Settings, where the picker is.
  // Kept current from <html data-theme-id>, which applyTheme sets on every change.
  function renderThemeStatus() {
    const id = document.documentElement.dataset.themeId;
    const name = (allThemes().find((t) => t.id === id) ?? chosenTheme()).name.replace(/^ExecFlow /, "").replace(/ \(match device\)$/, "");
    if (L.status.theme.textContent !== `Theme: ${name}`) L.status.theme.textContent = `Theme: ${name}`;
  }
  renderThemeStatus();
  new MutationObserver(renderThemeStatus).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-id"] });
  L.status.theme.addEventListener("click", () => openSettings(L.status.theme));

  /** Ctrl+`: the output (a collapsed panel opens), or the Output tab with nothing printed yet. */
  function goToOutput() {
    if (L.narrow()) L.showView("output");
    L.showPanelTab("output");
    // Nothing printed yet: the Output tab (phones: the dock's toggle).
    if (!output.focus()) (L.narrow() ? L.dockToggle : L.panelTabs.output).focus();
  }
  const focused = () => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);

  /** Focus code (1100 px and wider): Shift+Alt+Enter, the code board's head, the palette. */
  function toggleFocusCode() {
    if (!L.chartOnBoard()) return notice.show("Focus code needs a window 1100 pixels wide or wider.", { tone: "info" });
    L.board.setFocusMode(!L.board.focusMode());
  }
  // The browser's own full screen (the palette's Full screen; only ever from that key or click, a
  // user gesture). The whole page goes full screen, not #app: menus and dialogs live on
  // document.body. Escape, or the browser's own control, leaves it; fullscreenchange follows both.
  const fullScreenAvailable = () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";
  function toggleFullScreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen().catch((e: unknown) => notice.show(`Full screen didn't open: ${errorText(e)}`, { tone: "info" }));
  }
  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement !== null;
    root.dataset.fullscreen = String(on);
    announcer.say(on ? "Full screen. Press Escape to leave it." : "Full screen is off.");
  });

  // ---------------------------------------------------------------- examples and the command palette
  // Both are lazy chunks (.claude/design/batch3/p.md): the shell keeps their entry points only.
  let examplesChunk: Promise<typeof import("./examples-dialog")> | null = null;
  function openExamples(opener: HTMLElement | null = focused()) {
    examplesChunk ??= import("./examples-dialog");
    examplesChunk.then(
      (m) => m.openExamples({ taken: (p) => entries.some((e) => foldKey(e.path) === foldKey(p)), create: (p, text) => void addFile(p, text).then((r) => r && notice.show(r.message, { tone: r.readOnly ? "info" : "error" })), returnTo: opener }),
      (e: unknown) => {
        examplesChunk = null;
        notice.show(`The examples couldn't open: ${errorText(e)}`);
      },
    );
  }
  // Save as PDF (.claude/design/pdf.md): a lazy chunk too. The open file starts checked (else the
  // file chosen in the list); an open file is read from its editor, unsaved typing included.
  let printChunk: Promise<typeof import("./print-dialog")> | null = null;
  function openPrint(opener: HTMLElement | null = focused()) {
    printChunk ??= import("./print-dialog");
    printChunk.then(
      (m) => {
        const active = fileOf(editors.activeId)?.path;
        const chosen = tree.selectedNode();
        let storage: Storage | null = null;
        try {
          storage = localStorage;
        } catch {
          // storage blocked: the defaults, and changes last for the opening
        }
        m.openPrintDialog({
          files: entries.filter((e) => e.kind === "file" && !e.opaque).map((e) => e.path),
          checked: active ? [active] : chosen?.kind === "file" && !chosen.opaque ? [chosen.path] : [],
          read: async (path) => {
            const id = editors.idForPath(path);
            const state = id ? editors.state(id) : null;
            return { path, state, text: state ? state.doc.toString() : await store.readFile(ws, path) };
          },
          lastRun: (path) => runRecords.get(path) ?? null,
          // Should the file list have been hidden meanwhile (Files, or the phone's drawer), focus
          // goes to Files, not to a hidden More file actions.
          app: root, notice, storage, returnTo: () => (opener && opener.getClientRects().length === 0 ? L.drawerToggle : opener),
        });
      },
      (e: unknown) => {
        printChunk = null;
        notice.show(`Save as PDF couldn't open: ${errorText(e)}`);
      },
    );
  }
  /**
   * Adds a file at `path` with `text` and opens it (an example, a code link): null once it is added,
   * else why not. It shows no notice itself: the caller says why where the student is looking.
   */
  async function addFile(path: WsPath, text: string): Promise<AddRefusal | null> {
    if (!canWrite()) return { message: readOnlyText(), readOnly: true };
    try {
      await store.createFile(ws, path, text);
    } catch (e) {
      return { message: storageMessage(e) };
    }
    await refreshTree();
    await openFile(path, { focus: true });
    announcer.say(`Added ${path}. Press ${isMac() ? "Command" : "Control"} Enter to run it.`);
    return null;
  }

  /**
   * A folder from a code link (format 2), added as a new folder at the top: every name and byte goes
   * through importFiles, as a folder import does. Files it refuses are named in a notice; none added
   * is a refusal the dialog shows.
   */
  async function addFolder(folder: WsPath, files: readonly { name: string; text: string }[]): Promise<AddRefusal | null> {
    if (!canWrite()) return { message: readOnlyText(), readOnly: true };
    const enc = new TextEncoder();
    let result: Awaited<ReturnType<typeof store.importFiles>>;
    try {
      result = await store.importFiles(ws, "", files.map((f) => ({ name: joinPath(folder, f.name), bytes: enc.encode(f.text) })));
    } catch (e) {
      return { message: storageMessage(e) };
    }
    if (!result.added.length) return { message: `The folder wasn't added: ${result.refused[0]?.reason ?? "nothing in it could be stored"}.` };
    await refreshTree();
    tree.reveal(result.added[0]);
    const first = result.added.find((p) => detectLanguage(p)) ?? result.added[0];
    await openFile(first, { focus: true });
    if (result.refused.length) notice.show(`Added ${folder} with ${plural(result.added.length, "file")}. Left out ${listNames(result.refused.map((r) => r.name))}: ${result.refused[0].reason}.`, { tone: "info" });
    announcer.say(`Added the folder ${folder} with ${plural(result.added.length, "file")}, and opened ${nameOf(first)}.`);
    return null;
  }

  // Report a problem... (report-dialog.ts): a lazy chunk, fetched when the command is chosen. The facts
  // are the closed set in core/report-problem.ts, read at that moment; the file's path is read only to
  // name its language, and never reaches the dialog.
  let reportChunk: Promise<typeof import("./report-dialog")> | null = null;
  function openReport(opener: HTMLElement | null = focused()) {
    reportChunk ??= import("./report-dialog");
    reportChunk.then(
      (m) =>
        m.openReportProblem({
          facts: () => ({
            version: __APP_VERSION__,
            userAgent: navigator.userAgent,
            language: detectLanguage(fileOf(editors.activeId)?.path ?? "")?.id ?? null,
            cppState: runtimes.state("cpp"),
            pythonState: runtimes.state("python"),
            pythonNeedsOnline: runtimes.pythonNeedsOnline(),
          }),
          returnTo: opener,
        }),
      (e: unknown) => {
        reportChunk = null;
        notice.show(`Report a problem couldn't open: ${errorText(e)}`);
      },
    );
  }

  let paletteChunk: Promise<typeof import("./palette")> | null = null;
  const loadPalette = () => (paletteChunk ??= import("./palette").catch((e: unknown) => {
    paletteChunk = null;
    throw e;
  }));
  const paletteApi: PaletteApi = {
    mac: isMac(),
    fileOpen: () => manager !== null && editors.activeId !== null,
    running: () => root.dataset.run === "running" || root.dataset.run === "waiting",
    python: () => runtimes.state("python") !== "idle" || detectLanguage(fileOf(editors.activeId)?.path ?? "")?.id === "python",
    connected: () => sync.connected(),
    canWrite,
    explainReadOnly,
    files: () => entries.filter((e) => e.kind === "file").map((e) => ({ path: e.path, opaque: Boolean(e.opaque) })),
    openPaths: () => open.map((f) => f.path),
    activePath: () => fileOf(editors.activeId)?.path ?? null,
    view: () => manager?.view ?? null,
    settings,
    notice,
    widthItems,
    board: () => (L.chartOnBoard() ? { chartShown: !L.board.chartHidden() && !L.board.focusMode(), beside: L.board.besideShown(), focus: L.board.focusMode() } : null),
    fullScreen: () => (fullScreenAvailable() ? { on: document.fullscreenElement !== null } : null),
    // The split editor: Developer profile, a file open, and not on a phone-wide window.
    split: () => (developerTools(settings.get()) && manager !== null && editors.activeId !== null && !L.narrow() ? { open: splitView !== null } : null),
    act: {
      run: () => void run(),
      runSteps: () => void run({ steps: true }),
      stop: stopRun,
      save: () => void saveAndSync(),
      open: (path) => void openFile(path, { focus: true }),
      close: () => void (editors.activeId && closeFile(editors.activeId)),
      newFile: () => startCreate("file"),
      newFolder: () => startCreate("dir"),
      examples: (opener) => openExamples(opener),
      rename: () => {
        const path = fileOf(editors.activeId)?.path;
        if (!path || explainReadOnly()) return;
        if (!L.drawerOpen()) L.openDrawer();
        tree.reveal(path);
        tree.startRename(path);
      },
      remove: () => {
        const node = tree.node(fileOf(editors.activeId)?.path ?? "");
        if (node) void removeEntry(node);
      },
      importFiles: () => void importFrom(false, ""),
      importFolder: () => void importFrom(true, ""),
      exportZip: () => void exportWorkspace(),
      savePdf: (opener) => openPrint(opener),
      share: (opener) => {
        const path = fileOf(editors.activeId)?.path;
        if (path) sync.share(path, opener);
      },
      download: () => {
        const path = fileOf(editors.activeId)?.path;
        if (path) void downloadPaths([path]);
      },
      downloadFolder: () => {
        const path = fileOf(editors.activeId)?.path;
        if (path && parentOf(path) !== "") void downloadPaths([parentOf(path)]);
      },
      chooseFiles: (opener) => void chooseFiles(opener),
      capture: (opener) => snippet.open(opener, opener.closest(".cm-editor") ? "context" : "head-key"),
      fileList: () => {
        L.openDrawer();
        tree.focus();
      },
      output: goToOutput,
      problems: () => {
        if (L.narrow()) L.showView("problems");
        L.showPanelTab("problems");
        L.panelTabs.problems.focus();
      },
      settings: (opener) => openSettings(opener),
      shortcuts: (opener) => shortcuts.open(opener),
      reportProblem: (opener) => openReport(opener),
      connect: () => sync.connect(),
      syncNow: () => void saveAndSync(),
      syncWithMessage: (opener) => sync.syncWithMessage(opener),
      // History (Developer profile; buildCommands lists it only then, and only when connected).
      history: (opener) => {
        if (developerTools(settings.get()) && sync.connected()) sync.history(fileOf(editors.activeId)?.path ?? null, opener);
      },
      restartPython,
      clearOutput: () => output.clear(),
      pythonConsole: openPythonConsole,
      toggleChart: () => {
        const shown = !L.board.chartHidden() && !L.board.focusMode();
        L.board.setChartHidden(shown);
        if (!shown && root.dataset.open !== "true") notice.show("Open a C, C++ or Python file to see its flowchart.", { tone: "info" });
      },
      toggleBeside: () => L.board.setBeside(!L.board.besideShown()),
      toggleFocus: toggleFocusCode,
      toggleFullScreen,
      split: openSplit,
      closeSplit: () => closeSplit(),
      otherPane: focusOtherPane,
    },
  };
  /** Opens the palette on `mode`; focus goes back to what had it (or to the top bar's Search). */
  function openPalette(mode: "all" | "commands", opener: HTMLElement | null = focused() ?? L.paletteButton) {
    if (wiped) return;
    loadPalette().then(
      // Checked again once the chunk is here: the tab may have been cleared while it loaded.
      (m) => void (wiped || m.openPalette(paletteApi, mode, opener)),
      (e: unknown) => notice.show(`Search couldn't open: ${errorText(e)}`),
    );
  }
  L.paletteButton.addEventListener("click", () => openPalette("all", L.paletteButton));
  // The sidebar's quick actions: the same palette, the flowchart (its board from 1100 px, the
  // Flowchart tab under that, its view on phones, where the drawer closes to show it), and a new
  // file's name field in the tree.
  L.quick.search.addEventListener("click", () => openPalette("all", L.quick.search));
  L.quick.flowchart.addEventListener("click", () => {
    if (L.narrow()) {
      L.closeDrawer(false);
      L.showView("flowchart");
      L.viewTabs.flowchart.focus();
    } else if (L.chartOnBoard() && root.dataset.open !== "true") notice.show("Open a C, C++ or Python file to see its flowchart.");
    else L.showPanelTab("flowchart", true);
  });
  L.quick.newFile.addEventListener("click", () => startCreate("file"));
  // Source control: GitHub sync, as pressing its status in the top bar (Connect GitHub when not
  // connected, Sync now, or the conflicts); the focus comes back here.
  // Focused first: WebKit doesn't focus a clicked button, and the dialog it opens gives the focus
  // back to what had it.
  L.quick.source.addEventListener("click", () => {
    L.quick.source.focus();
    sync.press(L.quick.source);
  });
  // Share (the code board's tab bar): the file menu's "Share link..." for the open file.
  L.shareButton.addEventListener("click", () => {
    const path = fileOf(editors.activeId)?.path;
    if (path) sync.share(path, L.shareButton);
  });
  for (const type of ["pointerover", "focusin"]) L.quick.search.addEventListener(type, () => prefetchPalette(), { once: true });
  // Fetched on the first sign of intent, so the chunk is usually there by the time it opens. Not while
  // offline: a prefetch is only a hint, and without the service worker's copy it can only fail (a
  // Ctrl+S offline once started a download that failed); opening the palette still loads it.
  const prefetchPalette = () => {
    if (navigator.onLine) void loadPalette().catch(() => {});
  };
  for (const type of ["pointerover", "focusin"]) L.paletteButton.addEventListener(type, prefetchPalette, { once: true });
  addEventListener("keydown", (e) => {
    if (e.key === "Control" || e.key === "Meta" || e.key === "F1") prefetchPalette();
  }, { capture: true });
  settings.onChange((now, before) => {
    if (now.codeSize !== before.codeSize) root.style.setProperty("--code-size", `${now.codeSize}px`);
    if (now.lineWrapping !== before.lineWrapping) editors.setPrefs({ lineWrapping: wrapsLines() });
    if (now.suggestOnTyping !== before.suggestOnTyping) editors.setPrefs({ suggestOnTyping: now.suggestOnTyping });
    if (now.enterAcceptsTop !== before.enterAcceptsTop) editors.setPrefs({ enterAcceptsTop: now.enterAcceptsTop });
  });

  async function signOutAndClear() {
    const ok = await confirmDialog({
      title: "Sign out and clear this computer?",
      body: [
        "This removes every file, setting and saved GitHub token ExecFlow keeps in this browser, then reloads the page.",
        "Files already synced to GitHub stay in the repository. Anything not synced is lost: export it first if you need it.",
        "On a shared computer, also sign out of github.com: the browser's GitHub session isn't ExecFlow's and stays signed in.",
      ],
      confirm: "Clear this computer",
      danger: true,
    });
    if (!ok) return;
    root.dataset.state = "clearing";
    runRecords.clear();
    // Every other tab drops its files and ends its own sign-in now (clearedElsewhere), so none of
    // them keeps the database open, or a token in memory, once this tab has gone.
    tab?.notifyCleared();
    await sync.signOut().catch(() => {});
    await tab?.close().catch(() => {});
    try {
      await deleteAllLocalData({ close: [db], onBlocked: () => notice.show("Close ExecFlow's other tabs to finish clearing this computer.", { tone: "warning" }) });
      const { deleteSecretsDb } = await import("../sync/token-store");
      await deleteSecretsDb();
      // History's cache (Developer profile) is GitHub content too.
      await import("../sync/history-cache").then((m) => m.deleteHistoryDb());
    } catch (e) {
      root.dataset.state = "ready";
      return notice.show(`Clearing didn't finish: ${errorText(e)}`);
    }
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith("codeeditor:")) localStorage.removeItem(key);
      sessionStorage.clear();
    } catch {
      // storage blocked: nothing kept there
    }
    location.reload();
  }

  /**
   * Another tab is clearing this computer (its "cleared" message, or the database being deleted):
   * on a shared computer this tab must keep nothing usable. Unsaved edits are dropped (the clearing
   * tab's confirm said anything not synced is lost), this tab's own GitHub sign-in ends (revoked,
   * and never refreshed or sealed again), and the page is left with only a Reload button. Reloading
   * then opens the cleared workspace: IndexedDB queues an open behind a pending delete.
   */
  function clearedElsewhere(): Promise<void> {
    wiped ??= (async () => {
      root.dataset.state = "clearing";
      runRecords.clear(); // the last student's program output goes with their files
      // Dialogs and menus live on document.body, outside root: Settings, Share, the repository
      // picker or the palette would otherwise stay open on the last student's work (a confirm
      // left open settles as "no"). Nothing opens again: the keys, the palette and code links
      // check `wiped`, and `entries` no longer lists a file.
      closeMenus();
      for (const dialog of document.querySelectorAll("dialog")) {
        if (dialog.open) dialog.close();
        dialog.remove();
      }
      entries = [];
      saves.drop();
      editors.setReadOnly(true);
      // Closed at once, so the clearing tab's delete never waits for this one.
      db.close();
      await sync.signOut().catch(() => {});
      // signOut waited for any seal this tab was writing; that seal may have opened (so made) the
      // secrets database again after the clearing tab deleted it. Deleting it here too means
      // whichever tab finishes last leaves nothing behind.
      await import("../sync/token-store").then((m) => m.deleteSecretsDb()).catch(() => {});
      await import("../sync/history-cache").then((m) => m.deleteHistoryDb()).catch(() => {});
      await tab?.close().catch(() => {});
      manager?.destroy();
      manager = null;
      editors = idle;
      open.length = 0;
      try {
        sessionStorage.clear();
      } catch {
        // storage blocked: nothing kept there
      }
      const reload = h("button", { type: "button", class: "btn primary" }, "Reload");
      reload.addEventListener("click", () => location.reload());
      root.replaceChildren(
        h(
          "div",
          { class: "start-failed empty-state", role: "alert", "data-empty": "cleared" },
          h("h1", { class: "empty-title" }, "ExecFlow was cleared in another tab"),
          h("p", { class: "empty-lede" }, "The files, settings and GitHub sign-in it kept in this browser are gone from this tab too. Reload to start again."),
          reload,
        ),
      );
      root.dataset.state = "cleared";
    })();
    return wiped;
  }

  // A new version was downloaded in the background: reload only when the user says so.
  document.addEventListener("codeeditor:update-ready", (e) => {
    const apply = (e as CustomEvent<() => void>).detail;
    notice.show("A new version of ExecFlow is ready.", {
      tone: "info",
      action: { label: "Reload now", run: () => void saves.flushAll().then(() => apply()) },
    });
  });

  // ---------------------------------------------------------------- the Run button and keyboard
  // A disabled Run (nothing open) does nothing: its description says why.
  L.runButton.addEventListener("click", (e) => {
    if (L.runButton.getAttribute("aria-disabled") === "true") return;
    void run({ repeat: e.detail > 1 });
  });

  addEventListener("keydown", (e) => {
    // Cleared in another tab: none of the app's keys run (the palette would list old files).
    if (e.defaultPrevented || wiped) return;
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const palette = paletteKey(e);
    // A modal dialog or an open menu owns the keyboard: nothing behind it runs, closes or moves (APG;
    // native menus do the same). Mod+S and the palette's keys still keep the browser's own Save page,
    // Print and Help away, as they do everywhere else in the app. (The palette's own dialog handles
    // its keys before this.)
    if (document.querySelector("dialog[open], .menu")) {
      if ((mod && !e.altKey && !e.shiftKey && key === "s") || palette) e.preventDefault();
      return;
    }
    if (mod && !e.altKey && key === "Enter") {
      e.preventDefault();
      void run({ repeat: e.repeat, key: true });
    } else if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && key === "Enter") {
      // Focus code (Visual Studio's full-screen key). In the code too: CodeMirror binds no
      // Shift-Alt-Enter, and the key never types (shortcuts.test.ts checks both).
      e.preventDefault();
      if (!e.repeat) toggleFocusCode();
    } else if (mod && !e.altKey && !e.shiftKey && key === "s") {
      e.preventDefault();
      void saveAndSync();
    } else if (mod && !e.altKey && key === ".") {
      e.preventDefault();
      stopRun();
    } else if (e.altKey && !mod && (key === "w" || e.code === "KeyW")) {
      const id = editors.activeId;
      if (!id) return;
      e.preventDefault();
      void closeFile(id);
    } else if (mod && e.shiftKey && (key === "e" || e.code === "KeyE")) {
      e.preventDefault();
      L.openDrawer();
      tree.focus();
    } else if (mod && (key === "`" || e.code === "Backquote")) {
      e.preventDefault();
      goToOutput();
    } else if (palette) {
      // The command palette: F1 and Ctrl+Shift+P on the commands, Ctrl+P on files and commands
      // (vscode.dev's keys; Ctrl+P is the browser's Print, which the app takes here).
      e.preventDefault();
      openPalette(palette);
    } else if (mod && key === "/" && !isTyping(e.target)) {
      // The Shortcuts list. No lone "?" (a one-character shortcut fires while someone types or
      // dictates outside a field, with no way to turn it off: WCAG 2.1.4).
      e.preventDefault();
      shortcuts.open();
    }
  });

  // ---------------------------------------------------------------- start
  tab.onRole(applyRole);
  tab.onStale(() => void reloadFromStorage("tab"));
  tab.onCleared(() => void clearedElsewhere());
  await tab.start();
  applyRole();
  // What was open last time is read before the tree is drawn: the first layout is then the final
  // one (the editor head and the switch in place, "Opening main.py" where the code will be, never a
  // "No file open" that isn't true, and nothing moving when the code arrives: review S, 2026-10-18),
  // and the editor downloads alongside the tree and the stash instead of after them.
  const ui = await store.getUiState(ws).catch((): UiState => ({ openTabs: [], activePath: null, expanded: [] }));
  restoring = ui.openTabs.find((p) => p === ui.activePath) ?? ui.openTabs[0] ?? null;
  if (restoring !== null) prefetchEditor();
  tree.setExpanded(ui.expanded);
  await refreshTree();
  await recoverTyping();
  for (const path of ui.openTabs) {
    if (entries.some((e) => e.path === path && e.kind === "file" && !e.opaque) && !open.some((f) => f.path === path)) open.push({ id: newId(), path });
  }
  const start = open.find((f) => f.path === ui.activePath) ?? open[0];
  restoring = start?.path ?? null;
  if (start) await activate(start.id);
  restoring = null;
  renderTabs();
  afterActiveChange();
  setRunning("idle");
  void refreshSyncCount();
  const rev = (await store.getWorkspace(ws))?.rev;
  if (rev !== undefined) tab.seen(rev);
  // Cleared in another tab while this one was starting: never load a sign-in.
  if (wiped) return;

  sync = mountSync({
    db,
    store,
    ws,
    tab,
    editors: () => editors,
    settings,
    notice,
    announce: (text) => announcer.say(text),
    statusSlot: L.syncSlot,
    flushSaves: async () => {
      saveFailure = "";
      if (!(await saves.flushAll())) throw new SaveFailed(saveFailure);
    },
    reload: async () => reloadFromStorage("sync"),
    openFile: async (path) => void (await openFile(path, { focus: true })),
    refreshWorkspaceInfo: async () => {
      const rec = await store.getWorkspace(ws);
      if (!rec) return;
      record = rec;
      renderWorkspaceName();
      void refreshSyncCount();
    },
  });
  // The sidebar starts with the workspace, or with the repository once one is connected (one name
  // for one thing), and where it lives.
  function renderWorkspaceName() {
    L.wsName.textContent = record.name;
    L.wsName.hidden = Boolean(record.remote);
    L.repoName.hidden = !record.remote;
    L.repoName.textContent = record.remote ? `${record.remote.owner}/${record.remote.repo}` : "";
    L.wsOwner.textContent = record.remote ? "On GitHub" : "On this computer";
  }
  renderWorkspaceName();
  void refreshSyncCount();
  started = true;
  root.dataset.state = "ready";
  // Once after an update (never on a first visit): a quiet notice that stays until it is dismissed.
  let browserStore: Storage | null = null;
  try {
    browserStore = localStorage;
  } catch {
    // storage blocked: nothing to compare with
  }
  // A workspace made before this page loaded means this student has been here before.
  const updated = whatsNew(browserStore, __APP_VERSION__, record.createdAt < performance.timeOrigin);
  if (updated) {
    notice.show(`Updated to ExecFlow ${updated}.`, {
      tone: "info",
      action: { label: "What's new", run: () => void window.open("/about#changelog", "_blank", "noopener,noreferrer") },
      pin: { key: "whats-new" },
    });
  }

  // The site's move to a new address (src/ui/address-move.ts): only at the old and the new address,
  // after the What's new notice so the move's notice is the one that stays.
  if (moveRole(location.origin, __MOVE_FROM__, __MOVE_TO__)) {
    void import("./address-move").then(
      (m) =>
        !wiped &&
        m.startAddressMove({
          root,
          notice,
          canWrite,
          readOnlyText,
          flush: async () => void (await saves.flushAll()),
          buildZip: () => workspaceZip(store, ws),
          downloadZip: () => void exportWorkspace(),
          // The normal zip import: readZip checks names, sizes, entry counts and bombs; importFiles
          // checks every name and byte again, never replaces a file, and needs the writer lock.
          prepareImport: async (zip) => {
            const { readZip } = await import("../storage/zip");
            const contents = await readZip(new Uint8Array(await zip.arrayBuffer()));
            return {
              count: contents.files.length,
              apply: async () => {
                const result = await store.importFiles(ws, "", contents.files.map((f) => ({ name: f.path, bytes: f.bytes })), { dirs: contents.dirs });
                await refreshTree();
                return { added: result.added.length, skipped: contents.refused.length + result.refused.length };
              },
            };
          },
        }),
      () => {
        // The chunk didn't load (offline at the old address): the site still works as before.
      },
    );
  }

  // Code links (#code=, src/core/code-link.ts) and short links (/s/<id>#<key>, src/core/short-link.ts):
  // the page opened at such an address offers what it holds, and so does a code link pasted into this
  // tab's address bar later (only the fragment changes, so the page doesn't reload). link-fragment.ts
  // took the link out of the address before anything else ran, in every tab (a reload or a bookmark
  // keeps neither the code nor the key), and hands it over here from memory.
  let codeLinkChunk: Promise<typeof import("./code-link-dialog")> | null = null;
  function openLink(link: LinkFragment) {
    if (wiped) return;
    codeLinkChunk ??= import("./code-link-dialog");
    codeLinkChunk.then(
      (m) => {
        if (wiped) return;
        const deps: CodeLinkDeps = {
          taken: (p) => entries.some((e) => foldKey(e.path) === foldKey(p)),
          // The stored text after pending edits are saved: an identical copy is opened, not added again.
          same: async (p, text) => {
            const entry = entries.find((e) => foldKey(e.path) === foldKey(p) && e.kind === "file");
            if (!entry) return null;
            await saves.flushAll();
            return (await store.readFile(ws, entry.path).catch(() => null)) === text ? entry.path : null;
          },
          // A top-level folder with exactly the link's files, saved text included: the first copy opens.
          sameFolder: async (files) => {
            const wanted = new Map(files.map((f) => [foldKey(f.name), f.text]));
            const candidates = entries.filter((e) => e.kind === "dir" && !e.path.includes("/"));
            if (candidates.length) await saves.flushAll();
            for (const dir of candidates) {
              const inside = entries.filter((e) => e.kind === "file" && isInside(e.path, dir.path));
              if (inside.length !== wanted.size) continue;
              let match = true;
              for (const e of inside) {
                const text = wanted.get(foldKey(e.path.slice(dir.path.length + 1)));
                if (text === undefined || (await store.readFile(ws, e.path).catch(() => null)) !== text) {
                  match = false;
                  break;
                }
              }
              if (match) return dir.path;
            }
            return null;
          },
          open: async (p) => {
            tree.reveal(p);
            await openFile(p, { focus: true });
          },
          add: (p, text) => addFile(p, text),
          addFolder,
          notice,
          preview: { runtimes, runSettings: () => ({ limits: runLimits(settings.get()), build: buildOptions(settings.get()) }), wrapsLines },
        };
        return link.kind === "short" ? m.openShortCodeLink(link.pathname, link.hash, deps) : m.openCodeLink(link.hash, deps);
      },
      () => {
        codeLinkChunk = null;
        // The link already left the address, so a reload wouldn't bring it back: it is opened again from where it came.
        notice.show(`The ${link.kind === "short" ? "short" : "code"} link couldn't open. Check the connection, then open the link again.`);
      },
    );
  }
  // /move runs without cross-origin isolation (vite.config.ts "/move"), so another site that opened
  // it can keep a handle to the tab and change its fragment: there code links are never taken.
  if (location.pathname === MOVE_PATH) root.dataset.codeLinks = "off";
  else onLinkFragment(openLink);
}
