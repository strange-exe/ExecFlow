// The console's Console tab (Developer profile; a lazy chunk: workbench.ts loads it the first time
// the tab opens or the palette's "Open the Python console" runs): an interactive Python session.
//
// The interpreter is the console's own (src/runner/python-console.ts), never the runner's, so a
// session can't change what Run or the editor's checks see. Python starts only when something is
// entered or "Start Python" is pressed, never by opening the tab: on a first visit that is the one
// download, as Run's is.
//
// What it shows is untrusted: program output, tracebacks and echoed input are text nodes only (h()
// and appendData), exactly as the Output tab draws a run's output, raw (a program's hidden or
// bidirectional characters are printed as they are there too). Notes are the app's own sentences.
// The log is role="log": only what is appended is announced, never the whole log again.
//
// Keys in the input (a labelled multi-line text field): Enter runs a complete input and continues an
// unfinished one on the next line; Shift+Enter always adds a line; Up and Down (on the first or last
// line) recall this session's inputs; Ctrl+C with nothing selected interrupts a running input (or
// drops the typed one); Tab indents, and Escape then Tab moves on, as in the editor.
import "../styles/python-console.css";
import type { RunLimits, WorkspaceFile, WsPath } from "../core/types";
import { PythonConsole, type ConsoleOutcome } from "../runner/python-console";
import { createPythonWorker } from "../runner/python-runner";
import { ConsoleHistory, echoText, installAttempt, nextIndent, toPush } from "./console-input";
import { h, shown } from "./dom";
import { icon } from "./icons";

export interface ConsoleHost {
  /** The open file when it is a Python file (Run file in console), else null. */
  pythonFile(): WsPath | null;
  /** The files a run of `path` gets (saved first, as Run gathers them), or why there are none. */
  runFiles(path: WsPath): Promise<WorkspaceFile[] | string>;
  /** Run's limits from Settings, applied per input; `seconds` is the time limit in words. */
  limits(): RunLimits & { seconds: number };
}

export interface ConsoleView {
  element: HTMLElement;
  /** Puts the caret in the input. */
  focus(): void;
  /** The open file changed: Run file in console follows it. */
  refresh(): void;
  /** Ends the session (the profile is no longer Developer); a later input starts a new one. */
  close(): void;
}

type ViewState = "idle" | "booting" | "ready" | "running" | "waiting" | "failed";

/** The log keeps about this many characters; older blocks go (removing them announces nothing). */
const LOG_CHARS = 2_000_000;
const BLOCK_CHARS = 8 * 1024;
const MAX_BLOCK_CHARS = 256 * 1024;
const MAX_ROWS = 12;

export const INSTALL_NOTE = "The console can't install packages: it has Python's standard library, numpy and pandas.";

export function createConsoleView(host: ConsoleHost, session = new PythonConsole(createPythonWorker)): ConsoleView {
  const history = new ConsoleHistory();

  // ---------------------------------------------------------------- the bar
  const startButton = h("button", { type: "button", class: "btn small", id: "pyc-start" }, icon("play-fill"), "Start Python");
  const fileButton = h("button", { type: "button", class: "btn ghost small", id: "pyc-run-file", title: "Run the open Python file in this session, so its names stay" }, icon("file-py"), "Run file in console");
  const stopButton = h("button", { type: "button", class: "btn ghost small", id: "pyc-stop", title: "Interrupt the running input (Ctrl+C)" }, icon("stop-fill"), "Stop");
  const restartButton = h("button", { type: "button", class: "btn ghost small", id: "pyc-restart", title: "A new session: every name is cleared" }, icon("arrow-clockwise"), "Restart console");
  const clearButton = h("button", { type: "button", class: "btn ghost small", id: "pyc-clear", title: "Clear the console's text (the session keeps its names)" }, icon("eraser"), "Clear");
  const stateWords = h("span", { class: "pyc-state", id: "pyc-state" });
  const bar = h("div", { class: "checks-bar pyc-bar" }, startButton, fileButton, stopButton, restartButton, clearButton, stateWords);

  // ---------------------------------------------------------------- the log
  const hint = h("p", { class: "console-hint pyc-empty" }, "Type Python below and press Enter. Python starts the first time you do, or with Start Python.");
  const log = h("pre", { class: "console pyc-log", id: "pyc-log", role: "log", "aria-label": "Python console" });
  const scroller = h("div", { class: "console-scroll pyc-scroll" }, hint, log);
  let stuck = true;
  scroller.addEventListener("scroll", () => {
    stuck = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
  }, { passive: true });

  // ---------------------------------------------------------------- the input
  const gutter = h("span", { class: "pyc-gutter", "aria-hidden": "true" }, ">>>");
  const field = h("textarea", {
    id: "pyc-input",
    class: "pyc-field",
    rows: "1",
    spellcheck: "false",
    autocapitalize: "none",
    autocorrect: "off",
    autocomplete: "off",
    "aria-describedby": "pyc-hint",
  });
  const label = h("label", { class: "visually-hidden", for: "pyc-input", id: "pyc-label" }, "Python input");
  const keyHint = h("p", { class: "pyc-hint", id: "pyc-hint" });
  const form = h("div", { class: "pyc-input" }, label, h("div", { class: "pyc-row" }, gutter, field), keyHint);
  const element = h("div", { class: "pyc-view", id: "python-console", "data-state": "idle", "data-inputs": "0" }, bar, scroller, form);

  // ---------------------------------------------------------------- state
  let state: ViewState = "idle";
  let replyTo: ((line: string | null) => void) | null = null;
  let block: HTMLElement | null = null;
  let blockChars = 0;
  let total = 0;
  let lastChar = "";
  let pending: { cls: string; text: string }[] = [];
  let frame = 0;
  let escaped = false;
  let finished = 0;
  /** An input is with Python (from Enter until its outcome). */
  let inFlight = false;

  function setState(next: ViewState, words?: string) {
    state = next;
    element.dataset.state = next;
    const busy = next === "running" || next === "waiting" || next === "booting";
    // Stop interrupts an input; Python starting up with nothing typed has nothing to stop.
    stopButton.hidden = !inFlight;
    startButton.hidden = session.started() || busy;
    restartButton.hidden = !session.started() && !busy;
    stateWords.textContent = words ?? STATE_WORDS[next];
    const waiting = next === "waiting";
    label.textContent = waiting ? "Input for the program" : "Python input";
    gutter.hidden = waiting;
    keyHint.textContent = waiting
      ? "Enter sends the line. Ctrl+D ends input. Ctrl+C or Stop interrupts."
      : next === "running" || next === "booting"
        ? "Running. Ctrl+C or Stop interrupts it."
        : "Enter runs. Shift+Enter adds a line. Up and Down recall inputs. Escape, then Tab, moves on.";
    refresh();
  }

  /** Run file in console is quieter while no Python file is open (still enabled: pressed, it says why). */
  function refresh() {
    fileButton.toggleAttribute("data-why", host.pythonFile() === null);
  }
  for (const type of ["pointerenter", "focus"]) fileButton.addEventListener(type, refresh);

  // ---------------------------------------------------------------- writing to the log
  function target(): HTMLElement {
    if (!block || (blockChars >= BLOCK_CHARS && lastChar === "\n") || blockChars >= MAX_BLOCK_CHARS) {
      block = h("span", { class: "out-block" });
      blockChars = 0;
      log.append(block);
    }
    return block;
  }

  function flush() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!pending.length) return;
    hint.hidden = true;
    for (const { cls, text } of pending) {
      const into = target();
      const last = into.lastElementChild;
      // Same stream as the last piece: appended to its text node (only the new text is announced).
      if (last instanceof HTMLElement && last.dataset.stream === cls && last.lastChild instanceof Text) last.lastChild.appendData(text);
      else into.append(h("span", { class: cls, "data-stream": cls }, text));
      blockChars += text.length;
      total += text.length;
      lastChar = text.slice(-1);
    }
    pending = [];
    // Past the log's size, the oldest blocks go.
    while (total > LOG_CHARS && log.firstElementChild && log.firstElementChild !== block) {
      total -= log.firstElementChild.textContent?.length ?? 0;
      log.firstElementChild.remove();
    }
    if (!log.hasAttribute("tabindex")) log.tabIndex = 0;
    if (stuck) scroller.scrollTop = scroller.scrollHeight;
  }

  /** Text in the log: "out", "err" (program output, raw), "echo" (what was typed), "pyc-in" (an input with its prompts). */
  function write(cls: string, text: string) {
    if (!text) return;
    pending.push({ cls, text });
    frame ||= requestAnimationFrame(flush);
  }

  /** A plain sentence of the app's own (not program output), on a line of its own. */
  function note(text: string, tone: "info" | "warning" = "info") {
    flush();
    hint.hidden = true;
    const into = target();
    // On a line of its own, as the Output tab's notes.
    if (lastChar && lastChar !== "\n") into.append("\n");
    into.append(h("span", { class: `note ${tone}`, "data-stream": "note" }, icon(tone === "warning" ? "warning" : "info"), ` ${text}\n`));
    blockChars += text.length + 2;
    total += text.length + 2;
    lastChar = "\n";
    if (!log.hasAttribute("tabindex")) log.tabIndex = 0;
    if (stuck) scroller.scrollTop = scroller.scrollHeight;
  }

  // ---------------------------------------------------------------- the field
  function fit() {
    const lines = field.value.split("\n").length;
    field.rows = Math.min(MAX_ROWS, Math.max(1, lines));
    gutter.textContent = [">>>", ...Array.from({ length: lines - 1 }, () => "...")].join("\n");
  }
  field.addEventListener("input", fit);

  function setField(text: string) {
    field.value = text;
    fit();
    field.setSelectionRange(text.length, text.length);
  }

  const onFirstLine = () => field.value.lastIndexOf("\n", field.selectionStart - 1) === -1;
  const onLastLine = () => field.value.indexOf("\n", field.selectionEnd) === -1;

  field.addEventListener("keydown", (e) => {
    const wasEscaped = escaped;
    escaped = e.key === "Escape";
    if (e.isComposing) return;
    if (e.key === "Tab") {
      // Escape, then Tab: the focus moves on (WCAG 2.1.2), as in the editor.
      if (wasEscaped || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (e.shiftKey) dedent();
      else field.setRangeText("    ", field.selectionStart, field.selectionEnd, "end");
      fit();
      return;
    }
    const plainC = e.key.toLowerCase() === "c" && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (plainC && field.selectionStart === field.selectionEnd) {
      e.preventDefault();
      if (inFlight) session.stop();
      else if (field.value) {
        // As Python's prompt does: what was typed is dropped, with KeyboardInterrupt.
        write("pyc-in", echoText(field.value));
        write("err", "KeyboardInterrupt\n");
        setField("");
      }
      return;
    }
    if (state === "waiting") {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendLine(field.value);
      } else if (e.key.toLowerCase() === "d" && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault();
        sendLine(null);
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      void submit();
      return;
    }
    if (e.key === "ArrowUp" && !e.shiftKey && !e.altKey && field.selectionStart === field.selectionEnd && onFirstLine()) {
      const back = history.up(field.value);
      if (back !== null) {
        e.preventDefault();
        setField(back);
      }
    } else if (e.key === "ArrowDown" && !e.shiftKey && !e.altKey && field.selectionStart === field.selectionEnd && onLastLine()) {
      const next = history.down(field.value);
      if (next !== null) {
        e.preventDefault();
        setField(next);
      }
    }
  });

  function dedent() {
    const at = field.value.lastIndexOf("\n", field.selectionStart - 1) + 1;
    const spaces = /^ {1,4}/.exec(field.value.slice(at))?.[0].length ?? 0;
    if (spaces) field.setRangeText("", at, at + spaces, "end");
  }

  function sendLine(line: string | null) {
    const reply = replyTo;
    if (!reply) return;
    replyTo = null;
    write(line === null ? "echo end" : "echo", line === null ? "(end of input)\n" : `${line}\n`);
    setField("");
    setState("running");
    reply(line === null ? null : `${line}\n`);
  }

  // ---------------------------------------------------------------- running
  function outcomeNote(outcome: ConsoleOutcome, source: string | null) {
    const limits = host.limits();
    if (outcome.status === "timeout") note(`Time limit reached (${limits.seconds} s per input), so the input was stopped.`, "warning");
    else if (outcome.status === "output-limit") note(`Output limit reached (${limits.outputCap.toLocaleString("en")} characters per input), so the input was stopped.`, "warning");
    if (outcome.message) note(outcome.message, outcome.status === "unavailable" || outcome.restarted ? "warning" : "info");
    if (source !== null && outcome.status === "error" && installAttempt(source)) note(INSTALL_NOTE);
  }

  async function execute(what: Parameters<PythonConsole["submit"]>[0], echo: () => void): Promise<ConsoleOutcome | null> {
    let echoed = false;
    const ensureEcho = () => {
      if (!echoed) {
        echoed = true;
        echo();
      }
    };
    inFlight = true;
    setState(session.state === "ready" ? "running" : "booting");
    let outcome: ConsoleOutcome;
    try {
      outcome = await session.submit(what, {
        onOutput: (stream, text) => {
          ensureEcho();
          write(stream === "stderr" ? "err" : "out", text);
        },
        onInputRequest: () => {
          ensureEcho();
          flush();
          replyTo = (line) => session.provideInput(line);
          setState("waiting");
          field.focus({ preventScroll: true });
        },
        onPhase: (phase, detail, progress) => {
          if (phase === "running") setState(state === "waiting" ? "waiting" : "running");
          else if (phase === "downloading") setState("booting", progress && progress.total ? `Downloading Python: ${(progress.loaded / 1e6).toFixed(1)} of ${(progress.total / 1e6).toFixed(1)} MB` : `Loading ${detail ?? "Python"}`);
          else setState("booting");
        },
      }, host.limits());
    } catch (e) {
      inFlight = false;
      ensureEcho();
      note(`The console couldn't run that: ${e instanceof Error ? e.message : String(e)}`, "warning");
      setState(session.state === "failed" ? "failed" : session.started() ? "ready" : "idle");
      return null;
    }
    inFlight = false;
    replyTo = null;
    if (outcome.status !== "more" && outcome.status !== "need-packages") ensureEcho();
    flush();
    // How many inputs have ended, and how the last one did (for tests and tools: never wording).
    element.dataset.inputs = String(++finished);
    element.dataset.outcome = outcome.status;
    setState(outcome.status === "unavailable" ? "failed" : session.started() ? "ready" : "idle");
    return outcome;
  }

  async function submit() {
    // One input at a time; while Python starts (Start Python), an input waits for it.
    if (inFlight) return;
    const text = field.value;
    if (!text.trim()) {
      // An empty line: a new prompt, as in Python's REPL.
      write("pyc-in", ">>>\n");
      setField("");
      return;
    }
    const source = toPush(text);
    const outcome = await execute({ kind: "source", source }, () => write("pyc-in", echoText(source)));
    if (!outcome) return;
    if (outcome.status === "more") {
      // Unfinished (an open bracket, a block): the next line, indented, with the caret on it.
      const indent = nextIndent(text);
      setField(`${text}\n${indent}`);
      return;
    }
    if (outcome.status === "need-packages") {
      write("pyc-in", echoText(source));
      outcomeNote(outcome, source);
      return;
    }
    history.add(source.replace(/\n$/, ""));
    setField("");
    outcomeNote(outcome, source);
  }

  async function runFile() {
    if (inFlight) return;
    const path = host.pythonFile();
    if (!path) return note("Open a Python file to run it in the console.");
    const files = await host.runFiles(path);
    if (typeof files === "string") return note(files, "warning");
    const outcome = await execute({ kind: "file", files, entry: path }, () => note(`Ran ${shown(path)} in the console; its names stay in the session.`));
    if (outcome) outcomeNote(outcome, null);
  }

  startButton.addEventListener("click", () => {
    session.start();
    setState(session.state === "ready" ? "ready" : "booting");
    field.focus({ preventScroll: true });
  });
  fileButton.addEventListener("click", () => void runFile());
  stopButton.addEventListener("click", () => session.stop());
  restartButton.addEventListener("click", () => {
    const was = session.started();
    session.restart();
    if (was) note("The console was restarted: a new session with no names.");
    setState(session.state === "ready" ? "ready" : session.started() ? "booting" : "idle");
    field.focus({ preventScroll: true });
  });
  clearButton.addEventListener("click", () => {
    cancelAnimationFrame(frame);
    frame = 0;
    pending = [];
    log.replaceChildren();
    log.removeAttribute("tabindex");
    block = null;
    blockChars = 0;
    total = 0;
    lastChar = "";
    hint.hidden = false;
    field.focus({ preventScroll: true });
  });
  // The session's own start-up (Start Python, a restart): the bar follows it while nothing runs.
  session.onState((s) => {
    if (inFlight) return;
    if (s === "booting") {
      const progress = session.downloadShown();
      setState("booting", progress && progress.total ? `Downloading Python: ${(progress.loaded / 1e6).toFixed(1)} of ${(progress.total / 1e6).toFixed(1)} MB` : undefined);
    } else if (s === "ready") setState("ready");
    else if (s === "failed") {
      setState("failed");
      if (session.needsOnline) note("Python needs a one-time download the first time it starts, and this device is offline. Connect, then try again.", "warning");
    } else if (s === "idle") setState("idle");
  });

  setState("idle");
  fit();
  return {
    element,
    focus: () => field.focus(),
    refresh,
    close: () => {
      session.close();
      replyTo = null;
      setState("idle");
    },
  };
}

const STATE_WORDS: Record<ViewState, string> = {
  idle: "Python not started",
  booting: "Starting Python",
  ready: "Ready",
  running: "Running",
  waiting: "Waiting for input (timer paused)",
  failed: "Python couldn't start",
};
