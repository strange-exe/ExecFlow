// The console's Checks tab (a lazy chunk: workbench.ts loads it the first time the tab opens):
// the open file's practice checks. Each case is a name, the input the program reads, its
// command-line arguments and the output it should print; they are kept beside the program in
// `<file>.cases.json` (core/checks.ts). Run checks runs every case in turn through the same runner
// as Run, with the same limits (C and C++ build once), and each case says Passed, Failed, Timed out
// or Runtime error in words, with a line-by-line comparison for a failure (core/check-compare.ts).
//
// Everything here comes from files a student, an import or a pull wrote, and from programs that
// ran: it is all text (h() builds text nodes only; names and output pass through shown(), so a
// hidden character shows as a tag instead of reordering the line). A damaged cases file is named
// with its problem, and nothing in it runs or is written over.
import "../styles/checks.css";
import { COMPARE_RULE, diffLines, diffView, type DiffItem } from "../core/check-compare";
import { batchFailure, judge, OUTCOME_WORD, totalsWords, type Outcome } from "../core/check-run";
import {
  casesPathFor, caseProblem, cleanCaseName, MAX_CASE_NAME, MAX_CASE_TEXT, MAX_CASES, MAX_CASES_FILE_BYTES, nextCaseName, parseCases, serializeCases,
  type CheckCase,
} from "../core/checks";
import { nameOf } from "../core/paths";
import type { RunInput, RunPhase, RunResult, WsPath } from "../core/types";
import { parseArgs } from "../runner/run-args";
import { h, plural, shown } from "./dom";
import { icon, type IconName } from "./icons";

/** The open file as the view needs it: its path, and whether it is a program that runs (.py, .c, .cpp). */
export interface ChecksFile {
  path: WsPath;
  runnable: boolean;
}

/** A finished normal run of a file, for "Use the last run" (workbench.ts keeps the last one per file). */
export interface LastRun {
  input: string;
  args: string;
  output: string;
}

/** One case's run: its result and what it printed on each stream. */
export interface CaseRun {
  result: RunResult;
  stdout: string;
  stderr: string;
}

/** What the workbench does for the view: storage, the runner, the notice and the announcer. */
export interface ChecksHost {
  /** The open file, or null with none open. */
  file(): ChecksFile | null;
  canWrite(): boolean;
  /** Why this tab can't change files (the notice says it). */
  explainReadOnly(): void;
  /** The cases file's text: missing when there is none, an error sentence when it can't be read. */
  read(path: WsPath): Promise<{ text: string } | { missing: true } | { error: string }>;
  /**
   * Writes the cases file: `expect` is the text it was read with (null: there was none), so a file
   * changed meanwhile is never written over. Resolves to an error sentence, or null when saved.
   */
  write(path: WsPath, text: string, expect: string | null): Promise<string | null>;
  /**
   * Runs `path` once per input, in order (one build for C and C++). `each` gets every case's run;
   * returning false ends the batch. Refused (another run, the C/C++ download) with a sentence; else
   * the result that ended everything before any case ran (a failed build), or null.
   */
  run(path: WsPath, inputs: RunInput[], each: (index: number, run: CaseRun) => boolean | void, phase: (phase: RunPhase) => void): Promise<{ refused: string } | { early: RunResult | null }>;
  /** Stops the batch (the whole of it). */
  stop(): void;
  /** The last normal run of `path` that can become a case, or why there is none. */
  lastRun(path: WsPath): LastRun | string;
  confirm(title: string, body: string[], confirm: string): Promise<boolean>;
  /** Opens a file in the editor (the cases file, to read or fix it). */
  openFile(path: WsPath): void;
  notice(words: string): void;
  say(words: string): void;
}

export interface ChecksView {
  element: HTMLElement;
  /** The open file, or this tab's role, may have changed: read the cases again. */
  refresh(): void;
  /** Files changed in storage (the paths): the cases are read again when theirs is among them. */
  changed(paths: readonly WsPath[]): void;
  /** A normal run finished: "Use the last run" may be ready now. */
  lastRunChanged(): void;
}

type State = "none" | "unsupported" | "loading" | "ready" | "malformed" | "load-error";

/** A case's result, kept small: the comparison as drawn, not the whole output. */
interface CaseResult {
  outcome: Outcome;
  reason: string;
  ignored: string[];
  hints: string[];
  diff: { items: DiffItem[]; more: number; lined: boolean } | null;
  stderr: string;
}

/** What a case is run with and against: a result belongs to these, not to the case's place or name. */
const keyOf = (c: CheckCase) => JSON.stringify([c.input, c.args, c.expected]);
/** Errors printed alongside a failure: the first part only. */
const MAX_STDERR = 4000;

const OUTCOME_ICON: Record<Outcome | "pending" | "running", IconName> = {
  passed: "check-circle",
  failed: "x-circle",
  timeout: "warning",
  "runtime-error": "warning-circle",
  "not-run": "minus",
  pending: "minus",
  running: "play-fill",
};

export function createChecksView(host: ChecksHost): ChecksView {
  // ---------------------------------------------------------------- the elements
  const runButton = h("button", { type: "button", class: "btn small checks-run", id: "checks-run", "data-key": "run" });
  const addButton = h("button", { type: "button", class: "btn ghost small", id: "checks-add", "data-key": "add" }, icon("plus"), "Add case");
  const lastButton = h(
    "button",
    { type: "button", class: "btn ghost small", id: "checks-last", "data-key": "last", title: "Save the last run's input and output as a new case" },
    icon("terminal-window"),
    "Use the last run",
  );
  const totals = h("p", { class: "checks-totals", id: "checks-totals" });
  const bar = h("div", { class: "checks-bar" }, runButton, addButton, lastButton, totals);
  const rule = h("p", { class: "checks-rule", id: "checks-rule" }, COMPARE_RULE);
  const note = h("p", { class: "checks-note" });
  const message = h("div", { class: "checks-message-slot" });
  const formSlot = h("div", { class: "checks-form-slot" });
  const list = h("ol", { class: "checks-list", id: "checks-list", "aria-label": "Cases" });
  const scroller = h("div", { class: "checks-scroll" }, rule, note, message, formSlot, list);
  // Why a button can't act now (its description: why() below). One for the cases' Edit and Delete.
  const hidden = (id: string) => h("span", { class: "visually-hidden", id });
  const runWhy = hidden("checks-run-why");
  const addWhy = hidden("checks-add-why");
  const lastWhy = hidden("checks-last-why");
  const editWhyText = hidden("checks-edit-why");
  const element = h(
    "div",
    { class: "checks-view", "data-state": "none", "data-run": "idle", "data-batches": "0" },
    bar,
    scroller,
    runWhy,
    addWhy,
    lastWhy,
    editWhyText,
  );

  // ---------------------------------------------------------------- what is shown
  let state: State = "none";
  let path: WsPath | null = null;
  let cases: CheckCase[] = [];
  /** The cases file's text as last read or written (null: there is none): a write expects it. */
  let stored: string | null = null;
  /** Why the file can't be used (malformed, load-error). */
  let problem = "";
  /** Each file's results by case (keyOf), the batch's failure, and its totals: for this page only. */
  const results = new Map<WsPath, Map<string, CaseResult>>();
  const failures = new Map<WsPath, { words: string; detail: string }>();
  const totalsOf = new Map<WsPath, string>();
  /** The batch running now (one at a time): its file, cases, the case running, what the runner does. */
  let batch: { path: WsPath; cases: CheckCase[]; index: number; phase: RunPhase | null } | null = null;
  let batches = 0;
  /** The form open now: the case it edits (null: a new one). */
  let editing: { index: number | null } | null = null;
  let loads = 0;

  const resultsFor = (p: WsPath) => {
    let m = results.get(p);
    if (!m) results.set(p, (m = new Map()));
    return m;
  };
  const casesName = () => (path ? nameOf(casesPathFor(path)) : "");

  // ---------------------------------------------------------------- reading the cases
  async function load(force = false) {
    const file = host.file();
    const next = file?.path ?? null;
    const moved = next !== path;
    if (moved) closeForm(false);
    path = next;
    if (!file) return setState("none");
    if (!file.runnable) return setState("unsupported");
    const mine = ++loads;
    if (moved || state === "none" || state === "unsupported") setState("loading");
    const read = await host.read(file.path);
    if (mine !== loads) return;
    if ("missing" in read) {
      if (!force && !moved && stored === null && state === "ready") return;
      stored = null;
      cases = [];
      return setState("ready");
    }
    if ("error" in read) {
      problem = `Couldn't read ${shown(casesName())}: ${read.error}`;
      stored = null;
      return setState("load-error");
    }
    // Unchanged (a write of ours coming back): nothing to redraw, so focus stays where it is.
    if (!force && !moved && read.text === stored && state === "ready") return;
    stored = read.text;
    const parsed = parseCases(read.text, casesName());
    if (!parsed.ok) {
      problem = parsed.reason;
      cases = [];
      return setState("malformed");
    }
    cases = parsed.cases;
    if (editing?.index != null && editing.index >= cases.length) closeForm(false);
    setState("ready");
  }

  function setState(next: State) {
    state = next;
    render();
  }

  // ---------------------------------------------------------------- drawing
  /**
   * Unavailable with a reason: the button stays enabled and in the Tab order, its reason is its
   * description, and pressing it says the reason instead of acting (an enabled control a student
   * can reach and ask, rather than a silent disabled one).
   */
  function why(button: HTMLButtonElement, reason: string | null, holder: HTMLElement) {
    if (reason) {
      button.dataset.why = reason;
      holder.textContent = reason === "read-only" ? "This tab is read-only, so the cases can't be changed here." : reason;
      button.setAttribute("aria-describedby", holder.id);
    } else {
      delete button.dataset.why;
      button.removeAttribute("aria-describedby");
    }
  }

  const readOnly = () => !host.canWrite();
  /** Why the cases can't be changed now, or null. */
  function editWhy(): string | null {
    if (readOnly()) return "read-only";
    if (state === "malformed" || state === "load-error") return `Fix or delete ${shown(casesName())} first: ${problem}`;
    if (state !== "ready") return "Wait for the checks to load.";
    return null;
  }

  function render() {
    const focusKey = keyInFocus();
    element.dataset.state = state;
    element.dataset.run = batch ? "running" : "idle";
    const shownHere = batch !== null && batch.path === path;
    const usable = state === "ready" || state === "malformed" || state === "load-error";
    bar.hidden = !usable;
    rule.hidden = !usable;

    // Run checks, or Stop while this view's batch runs (anywhere: the batch is the view's).
    runButton.replaceChildren(icon(batch ? "stop-fill" : "play-fill"), batch ? "Stop" : "Run checks");
    runButton.dataset.running = String(batch !== null);
    why(
      runButton,
      batch
        ? null
        : state === "malformed" || state === "load-error"
          ? `${shown(casesName())} can't be used, so no check ran: ${problem}`
          : state === "ready" && cases.length === 0
            ? "Add a case first: the input the program reads and the output it should print."
            : state !== "ready"
              ? "Wait for the checks to load."
              : null,
      runWhy,
    );
    const editReason = editWhy();
    why(addButton, editReason ?? (cases.length >= MAX_CASES ? `A file can have at most ${MAX_CASES} cases.` : null), addWhy);
    const last = path ? host.lastRun(path) : "Open a file first.";
    why(lastButton, editReason ?? (typeof last === "string" ? last : null), lastWhy);

    totals.textContent = shownHere ? runningWords() : (path && totalsOf.get(path)) || "";

    // The note: no file, not a program, empty, read-only.
    const name = path ? shown(nameOf(path)) : "";
    const notes: string[] = [];
    if (state === "none") notes.push("Open a Python, C or C++ file to see its checks.");
    else if (state === "unsupported") notes.push(`Checks are for Python, C and C++ programs, and ${name} isn't one.`);
    else if (state === "loading") notes.push("Reading the checks...");
    else if (state === "ready" && cases.length === 0) {
      notes.push(`No checks for ${name} yet. Add a case: the input your program reads and the output it should print. They are kept in ${shown(casesName())}.`);
    }
    if (usable && readOnly()) notes.push("This tab is read-only: you can run these checks here, but not change them.");
    note.textContent = notes.join(" ");
    note.hidden = notes.length === 0;

    renderMessage();
    renderList();
    if (focusKey) restoreFocus(focusKey);
  }

  function runningWords(): string {
    if (!batch) return "";
    if (batch.phase === "compiling" || batch.phase === "linking") return "Building the program...";
    if (batch.phase === "downloading" || batch.phase === "booting") return "Starting...";
    return `Running case ${Math.min(batch.index + 1, batch.cases.length)} of ${batch.cases.length}...`;
  }

  /** The field error: a damaged file (with a way to open it), or what stopped the last batch. */
  function renderMessage() {
    const failure = path ? failures.get(path) : undefined;
    if (state === "malformed" || state === "load-error") {
      const open = h("button", { type: "button", class: "rl-link", id: "checks-open-file", "data-key": "open-file" }, `Open ${shown(casesName())}`);
      const p = casesPathFor(path!);
      open.addEventListener("click", () => host.openFile(p));
      message.replaceChildren(
        h(
          "div",
          { class: "field-error checks-message", id: "checks-message" },
          icon("warning-circle"),
          h("div", { class: "checks-message-text" }, h("p", null, problem), h("p", null, "Nothing in it runs until it is fixed. ", open)),
        ),
      );
    } else if (failure && !(batch && batch.path === path)) {
      message.replaceChildren(
        h(
          "div",
          { class: "field-error checks-message", id: "checks-message" },
          icon("x-circle"),
          h("div", { class: "checks-message-text" }, h("p", null, failure.words), failure.detail ? h("pre", { class: "checks-detail" }, failure.detail) : ""),
        ),
      );
    } else {
      message.replaceChildren();
    }
  }

  function renderList() {
    if (state !== "ready") return list.replaceChildren();
    const memo = path ? results.get(path) : undefined;
    const running = batch && batch.path === path ? batch : null;
    const editReason = editWhy();
    list.replaceChildren(
      ...cases.map((c, i) => {
        const key = keyOf(c);
        const isRunning = running !== null && running.index === i && running.cases[i] && keyOf(running.cases[i]) === key;
        const result = isRunning ? undefined : memo?.get(key);
        const outcome: Outcome | "pending" | "running" = isRunning ? "running" : (result?.outcome ?? "pending");
        const word = outcome === "running" ? "Running" : outcome === "pending" ? "Not run yet" : OUTCOME_WORD[outcome];
        const caseName = shown(c.name);
        const edit = h("button", { type: "button", class: "btn ghost small check-edit", "data-act": "edit", "aria-label": `Edit ${caseName}` }, icon("pencil-simple"), "Edit");
        const del = h("button", { type: "button", class: "btn ghost small check-delete", "data-act": "delete", "aria-label": `Delete ${caseName}` }, icon("trash"), "Delete");
        why(edit, editReason, editWhyText);
        why(del, editReason, editWhyText);
        edit.addEventListener("click", () => (edit.dataset.why ? explain(edit) : openForm(i)));
        del.addEventListener("click", () => (del.dataset.why ? explain(del) : void removeCase(i)));
        const head = h(
          "div",
          { class: "check-head" },
          h("span", { class: "check-status" }, icon(OUTCOME_ICON[outcome], "check-icon"), word),
          h("span", { class: "check-name" }, caseName),
          h("span", { class: "check-tools" }, edit, del),
        );
        const item = h("li", { class: "check", "data-outcome": outcome, "data-key": `case-${i}` }, head);
        if (result) {
          const body = resultBody(result);
          if (body) item.append(body);
        }
        return item;
      }),
    );
  }

  /** A result's words and comparison, or null for a plain pass. */
  function resultBody(r: CaseResult): HTMLElement | null {
    const parts: HTMLElement[] = [];
    if (r.reason) parts.push(h("p", { class: "check-reason" }, shown(r.reason)));
    const notes = [...r.hints, ...r.ignored.map((n) => `Not counted: ${n}`)];
    if (notes.length) parts.push(h("ul", { class: "check-notes" }, ...notes.map((n) => h("li", null, n))));
    if (r.outcome !== "passed" && r.diff) parts.push(diffTable(r.diff));
    if (r.outcome !== "passed" && r.stderr) {
      parts.push(h("p", { class: "check-label" }, "Errors it printed"), h("pre", { class: "check-stderr" }, shown(r.stderr)));
    }
    return parts.length ? h("div", { class: "check-body" }, ...parts) : null;
  }

  /** The comparison: a row per line, each changed one labelled Expected or Yours in words (not only a colour). */
  function diffTable(d: NonNullable<CaseResult["diff"]>): HTMLElement {
    const head = h(
      "thead",
      { class: "visually-hidden" },
      h("tr", null, h("th", { scope: "col" }, "Line"), h("th", { scope: "col" }, "Which output"), h("th", { scope: "col" }, "Text")),
    );
    const body = h("tbody");
    for (const item of d.items) {
      if (item.kind === "gap") {
        body.append(h("tr", { class: "check-gap", "data-kind": "gap" }, h("td", { colspan: "3" }, `${plural(item.count, "matching line")} not shown`)));
        continue;
      }
      const label = item.kind === "expected" ? "Expected" : item.kind === "actual" ? "Yours" : "Both";
      const text = item.text === "" ? h("span", { class: "check-blank" }, "(blank line)") : shown(item.text);
      body.append(
        h(
          "tr",
          { "data-kind": item.kind },
          h("td", { class: "check-line" }, String(item.line)),
          h("td", { class: "check-which" }, label),
          h("td", { class: "check-text" }, text),
        ),
      );
    }
    const caption = h("caption", { class: "check-label" }, d.lined ? "Expected and your output, lined up by line number (too long to match up line by line)" : "Expected and your output, line by line");
    const table = h("table", { class: "check-diff" }, caption, head, body);
    const wrap = h("div", { class: "check-diff-wrap" }, table);
    if (d.more) wrap.append(h("p", { class: "check-more" }, `${plural(d.more, "more line")} not shown.`));
    return wrap;
  }

  /** The focused control's place ("run", "case-2/edit"), to put focus back after a redraw. */
  function keyInFocus(): string | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !element.contains(active)) return null;
    const holder = active.closest<HTMLElement>("[data-key]");
    if (!holder) return null;
    return active.dataset.act ? `${holder.dataset.key}/${active.dataset.act}` : (holder.dataset.key ?? null);
  }
  function restoreFocus(key: string) {
    if (element.contains(document.activeElement) && document.activeElement !== document.body) {
      if (keyInFocus() === key) return;
    }
    const [holderKey, act] = key.split("/");
    const holder = element.querySelector<HTMLElement>(`[data-key="${holderKey}"]`);
    const target = act ? holder?.querySelector<HTMLElement>(`[data-act="${act}"]`) : holder;
    if (target && target.getClientRects().length) target.focus({ preventScroll: true });
  }

  function explain(button: HTMLElement) {
    const reason = button.dataset.why;
    if (reason === "read-only") host.explainReadOnly();
    else if (reason) host.notice(reason);
  }

  // ---------------------------------------------------------------- the form
  /** A labelled field; `hint` describes it (aria-describedby). */
  function field(id: string, label: string, control: HTMLInputElement | HTMLTextAreaElement, hint?: string) {
    control.id = id;
    const parts: HTMLElement[] = [h("label", { class: "stdin-label", for: id }, label), control];
    if (hint) {
      const hintId = `${id}-hint`;
      control.setAttribute("aria-describedby", hintId);
      parts.push(h("p", { class: "args-note", id: hintId }, hint));
    }
    return h("div", { class: "checks-field" }, ...parts);
  }

  function openForm(index: number | null) {
    if (batch) return host.notice("Wait for the checks to finish, or stop them, then edit the cases.");
    const c: CheckCase = index === null ? { name: nextCaseName(cases), input: "", args: "", expected: "" } : cases[index];
    editing = { index };
    const nameField = h("input", { type: "text", class: "checks-input", maxlength: String(MAX_CASE_NAME), autocomplete: "off", spellcheck: "false" });
    nameField.value = c.name;
    const inputField = h("textarea", { class: "stdin-field", rows: "3", spellcheck: "false", autocomplete: "off" });
    inputField.value = c.input;
    const argsField = h("input", { type: "text", class: "checks-input args-field", autocomplete: "off", spellcheck: "false" });
    argsField.value = c.args;
    const expectedField = h("textarea", { class: "stdin-field", rows: "3", spellcheck: "false", autocomplete: "off" });
    expectedField.value = c.expected;
    const error = h("p", { class: "field-error", id: "checks-form-error", hidden: true });
    const save = h("button", { type: "submit", class: "btn small primary" }, "Save case");
    const cancel = h("button", { type: "button", class: "btn ghost small" }, "Cancel");
    const title = h("h3", { class: "checks-form-title", id: "checks-form-title" }, index === null ? "New case" : `Edit ${shown(c.name)}`);
    const form = h(
      "form",
      { class: "checks-form", id: "checks-form", "aria-labelledby": "checks-form-title", novalidate: true },
      title,
      field("check-name", "Name", nameField),
      h(
        "div",
        { class: "checks-form-grid" },
        field("check-input", "Input", inputField, "What the program reads, as you would type it: one value per line."),
        field("check-expected", "Expected output", expectedField, "What the program should print."),
      ),
      field("check-args", "Arguments", argsField, "Command-line arguments, as in the Arguments field. Leave it empty for none."),
      error,
      h("div", { class: "checks-form-actions" }, save, cancel),
    );
    const fields = { name: nameField, input: inputField, args: argsField, expected: expectedField };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void submit(index, fields, error, save);
    });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeForm(true);
      }
    });
    cancel.addEventListener("click", () => closeForm(true));
    formSlot.replaceChildren(form);
    nameField.focus();
    nameField.select();
  }

  /** Closes the form; `focus`: back to what opened it (the case's Edit, or Add case). */
  function closeForm(focus: boolean) {
    const was = editing;
    editing = null;
    formSlot.replaceChildren();
    if (!focus || !was) return;
    const target = was.index === null ? addButton : element.querySelector<HTMLElement>(`[data-key="case-${was.index}"] [data-act="edit"]`);
    (target ?? addButton).focus();
  }

  type Fields = { name: HTMLInputElement; input: HTMLTextAreaElement; args: HTMLInputElement; expected: HTMLTextAreaElement };
  async function submit(index: number | null, f: Fields, error: HTMLElement, save: HTMLButtonElement) {
    const c: CheckCase = { name: cleanCaseName(f.name.value), input: f.input.value, args: f.args.value, expected: f.expected.value };
    // Which field the problem is in: it is marked, described by the error, and takes the focus.
    const fieldFor = (): HTMLElement | null => {
      if (!c.name || Array.from(c.name).length > MAX_CASE_NAME) return f.name;
      if (c.input.length > MAX_CASE_TEXT) return f.input;
      if (c.expected.length > MAX_CASE_TEXT) return f.expected;
      return f.args;
    };
    for (const el of Object.values(f)) {
      el.removeAttribute("aria-invalid");
      el.removeAttribute("aria-errormessage");
    }
    const wrong = caseProblem(c);
    if (wrong) {
      const el = fieldFor()!;
      showError(error, wrong);
      el.setAttribute("aria-invalid", "true");
      el.setAttribute("aria-errormessage", error.id);
      el.focus();
      host.say(wrong);
      return;
    }
    const next = cases.slice();
    if (index === null) next.push(c);
    else next[index] = c;
    save.disabled = true;
    const failed = await saveCases(next);
    save.disabled = false;
    if (failed) {
      showError(error, failed);
      host.say(failed);
      return;
    }
    const at = index ?? next.length - 1;
    editing = null;
    formSlot.replaceChildren();
    element.querySelector<HTMLElement>(`[data-key="case-${at}"] [data-act="edit"]`)?.focus();
    host.say(index === null ? `Added ${shown(c.name)}.` : `Saved ${shown(c.name)}.`);
  }

  function showError(error: HTMLElement, words: string) {
    error.replaceChildren(icon("warning-circle"), h("span", null, words));
    error.hidden = false;
  }

  /** Writes the cases; on success they are the ones shown. Resolves to an error sentence, or null. */
  async function saveCases(next: CheckCase[]): Promise<string | null> {
    const p = path;
    if (!p || state !== "ready") return "The checks aren't loaded.";
    if (readOnly()) return "This tab is read-only, so the cases can't be changed here.";
    if (next.length > MAX_CASES) return `A file can have at most ${MAX_CASES} cases.`;
    const text = serializeCases(next);
    if (new TextEncoder().encode(text).length > MAX_CASES_FILE_BYTES) {
      return `The cases would be larger than ${MAX_CASES_FILE_BYTES / 1024} KB, too much for one file. Shorten a case or remove one.`;
    }
    const failed = await host.write(p, text, stored);
    if (failed) {
      // Read again: the file on this computer is what the view should show.
      void load(true);
      return failed;
    }
    if (path === p) {
      stored = text;
      cases = next;
      render();
    }
    return null;
  }

  async function removeCase(index: number) {
    if (batch) return host.notice("Wait for the checks to finish, or stop them, then edit the cases.");
    const c = cases[index];
    if (!c) return;
    const ok = await host.confirm(`Delete the case ${shown(c.name)}?`, [`It is removed from ${shown(casesName())}.`], "Delete");
    if (!ok) return;
    const failed = await saveCases(cases.filter((_, i) => i !== index));
    if (failed) return host.notice(failed);
    host.say(`Deleted ${shown(c.name)}.`);
    const next = element.querySelector<HTMLElement>(`[data-key="case-${Math.min(index, cases.length - 1)}"] [data-act="edit"]`);
    (next ?? addButton).focus();
  }

  async function addLastRun() {
    if (!path) return;
    const last = host.lastRun(path);
    if (typeof last === "string") return host.notice(last);
    const c: CheckCase = { name: nextCaseName(cases), input: last.input, args: last.args, expected: last.output };
    const wrong = caseProblem(c, "The last run");
    if (wrong) return host.notice(wrong);
    const failed = await saveCases([...cases, c]);
    if (failed) return host.notice(failed);
    host.say(`Saved the last run as ${shown(c.name)}.`);
  }

  // ---------------------------------------------------------------- running
  async function runAll() {
    if (batch) {
      host.stop();
      return;
    }
    const p = path;
    if (!p || state !== "ready" || cases.length === 0) return;
    const run = cases.slice();
    const inputs: RunInput[] = [];
    for (const [i, c] of run.entries()) {
      const args = parseArgs(c.args);
      if (!args.ok) return host.notice(`Case ${i + 1}'s arguments can't be split: ${args.reason}`);
      inputs.push({ stdin: c.input, args: args.args });
    }
    batch = { path: p, cases: run, index: 0, phase: null };
    // The last batch's results, put back if this one is refused before it starts.
    const before = { results: new Map(resultsFor(p)), failure: failures.get(p), totals: totalsOf.get(p) };
    failures.delete(p);
    totalsOf.delete(p);
    const memo = resultsFor(p);
    for (const c of run) memo.delete(keyOf(c));
    render();
    let failure: { words: string; detail: string } | null = null;
    let ran = 0;
    let outcome: { refused: string } | { early: RunResult | null };
    try {
      outcome = await host.run(
        p,
        inputs,
        (index, r) => {
          // A batch that can't run any case (a syntax error, a runtime that couldn't start) says so once.
          if (index === 0) {
            const why = batchFailure(r.result);
            if (why) {
              failure = { words: why, detail: firstError(r.result) };
              return false;
            }
          }
          const c = run[index];
          const verdict = judge(r.result, r.stdout, c.expected);
          const cmp = verdict.comparison;
          const shownDiff = cmp && !cmp.pass ? diffOf(cmp.expected, cmp.actual) : null;
          const counted = verdict.outcome === "passed" || verdict.outcome === "failed";
          memo.set(keyOf(c), {
            outcome: verdict.outcome,
            reason: verdict.reason,
            // What the rule didn't count matters when the output was judged, not after a crash.
            ignored: counted ? (cmp?.ignored ?? []) : [],
            hints: cmp && !cmp.pass ? (cmp.actual.length === 0 ? ["It printed nothing.", ...cmp.hints] : cmp.hints) : [],
            diff: shownDiff,
            stderr: r.stderr.length > MAX_STDERR ? `${r.stderr.slice(0, MAX_STDERR)}\n...` : r.stderr,
          });
          if (verdict.outcome !== "not-run") ran++;
          if (batch) {
            batch.index = index + 1;
            batch.phase = null;
          }
          render();
        },
        (phase) => {
          if (!batch) return;
          batch.phase = phase;
          totals.textContent = batch.path === path ? runningWords() : totals.textContent;
        },
      );
    } catch (e) {
      outcome = { refused: `Couldn't run the checks: ${e instanceof Error ? e.message : String(e)}` };
    }
    batch = null;
    if ("refused" in outcome) {
      results.set(p, before.results);
      if (before.failure) failures.set(p, before.failure);
      if (before.totals) totalsOf.set(p, before.totals);
      render();
      host.notice(outcome.refused);
      return;
    }
    if (outcome.early) failure = { words: batchFailure(outcome.early) ?? "The program couldn't run.", detail: firstError(outcome.early) };
    // Cases the batch never reached (it was stopped, or nothing could run) say Not run.
    for (const c of run) {
      if (!memo.has(keyOf(c))) memo.set(keyOf(c), { outcome: "not-run", reason: "", ignored: [], hints: [], diff: null, stderr: "" });
    }
    const all = run.map((c) => memo.get(keyOf(c))!.outcome);
    let words: string;
    if (failure) {
      failures.set(p, failure);
      words = `No case ran. ${(failure as { words: string }).words}`;
    } else {
      words = totalsWords(all);
      if (ran < run.length) words = `Stopped. ${words}`;
    }
    totalsOf.set(p, failure ? "No case ran." : words);
    batches++;
    element.dataset.batches = String(batches);
    render();
    host.say(`Checks for ${shown(nameOf(p))}: ${words}`);
  }

  function diffOf(expected: string[], actual: string[]): CaseResult["diff"] {
    const { rows, lined } = diffLines(expected, actual);
    return { ...diffView(rows), lined };
  }

  /** "main.c, line 4: expected ';' after expression": the first error of a failed build, or "". */
  function firstError(result: RunResult): string {
    const d = result.diagnostics.find((x) => x.severity === "error");
    if (!d) return "";
    const where = d.path ? `${nameOf(d.path)}, line ${d.line}: ` : "";
    return shown(`${where}${d.message.split("\n")[0]}`);
  }

  // ---------------------------------------------------------------- wiring
  runButton.addEventListener("click", (e) => {
    // The second click of a double click does nothing (the Run rule): it would stop what it started.
    if (e.detail > 1) return;
    if (runButton.dataset.why) return explain(runButton);
    void runAll();
  });
  addButton.addEventListener("click", () => (addButton.dataset.why ? explain(addButton) : openForm(null)));
  lastButton.addEventListener("click", () => (lastButton.dataset.why ? explain(lastButton) : void addLastRun()));

  void load();
  return {
    element,
    refresh: () => void load(),
    changed(paths) {
      if (!path) return void load();
      const mine = casesPathFor(path);
      if (paths.some((p) => p === mine || p === path)) void load();
    },
    lastRunChanged: () => render(),
  };
}
