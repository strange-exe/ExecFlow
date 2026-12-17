// "Report a problem..." (the command palette's Help group): a dialog that shows, in a read-only box the
// student can read in full, the few facts a bug report needs (core/report-problem.ts: the app's
// version, what the browser reports about itself, the language of the open file, and whether the two
// runtimes are downloaded), with Copy details and a plain link to the project's public GitHub issues.
// It sends nothing: Copy puts the text on the student's clipboard, and the link is ordinary
// navigation (target=_blank, rel=noopener noreferrer, no query: the details travel only when the
// student pastes them). So the page's Content-Security-Policy needs no connect-src or form-action
// entry for it. A lazy chunk with its own stylesheet, so a first visit doesn't carry either. Every
// string is built with DOM text (h, textarea.value), never as markup; the browser's own string is
// untrusted and reaches the box through reportText, which puts it on one line and tags the
// characters that can't be seen.
// State attributes for tests: data-state ("ready") and data-copy ("copied" or "refused"), as the
// share dialog's. Works offline (the link needs a connection, nothing else does) and in a read-only
// tab (it reads nothing from the workspace and writes nothing to it).
import "../styles/report-problem.css";
import { ISSUES_URL } from "../about/site";
import { PUBLIC_NOTE, reportText, type ReportFacts } from "../core/report-problem";
import { closesDialog, dialogShell, openModal } from "./dialogs";
import { h, isMac, srOnly } from "./dom";
import { icon } from "./icons";
import { syncIcon } from "./sync-icons";

export interface ReportDeps {
  /** The facts, asked for when the dialog opens. */
  facts(): ReportFacts;
  readonly returnTo: HTMLElement | (() => HTMLElement | null) | null;
  /** navigator.clipboard.writeText, swappable in tests. */
  readonly writeText?: (text: string) => Promise<void>;
}

function clipboardWrite(text: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) return Promise.reject(new Error("no clipboard"));
    return navigator.clipboard.writeText(text);
  } catch (e) {
    return Promise.reject(e);
  }
}

export function openReportProblem(deps: ReportDeps): void {
  // One at a time: a second opening while it is on screen does nothing.
  if (document.querySelector("dialog#report-problem")) return;
  const text = reportText(deps.facts());
  const { dialog, body } = dialogShell("report-problem", "Report a problem", { wide: true });
  dialog.classList.add("report");

  const lede = h("p", { id: "report-lede" }, "These details can help with a report. Copy them, then paste them into a new issue on GitHub.");
  const details = h("textarea", { id: "report-details", class: "report-details", readonly: true, rows: text.split("\n").length, spellcheck: "false", autocomplete: "off", wrap: "soft" });
  details.value = text;
  const note = h("p", { id: "report-note" }, PUBLIC_NOTE);
  const result = h("p", { class: "result-line", id: "report-result", role: "status" });
  body.append(lede, h("label", { class: "report-details-label", for: "report-details" }, "Details"), details, note, result);
  dialog.setAttribute("aria-describedby", "report-lede report-note");

  const cancel = h("button", { type: "button", class: "btn", id: "report-close" }, "Close");
  const copy = h("button", { type: "button", class: "btn", id: "report-copy" }, icon("copy"), "Copy details");
  const issues = h(
    "a",
    { class: "btn primary", id: "report-issues", href: ISSUES_URL, target: "_blank", rel: "noopener noreferrer" },
    "Open GitHub issues",
    syncIcon("arrow-square-out"),
    srOnly(" (opens in a new tab)"),
  );
  dialog.append(h("div", { class: "dialog-actions" }, cancel, copy, issues));
  closesDialog(cancel, dialog);

  /** One sentence in the result line: a warning on the band, or a plain "done". */
  function say(message: string, tone: "done" | "warning") {
    delete result.dataset.tone;
    delete result.dataset.done;
    if (tone === "done") result.dataset.done = "";
    else result.dataset.tone = tone;
    result.replaceChildren(icon(tone === "done" ? "check-circle" : "warning", "result-icon"), h("span", null, message));
  }

  copy.addEventListener("click", async () => {
    try {
      await (deps.writeText ?? clipboardWrite)(text);
      dialog.dataset.copy = "copied";
      say("Copied the details. Paste them into your report on GitHub.", "done");
    } catch {
      // The browser refused: the text is selected in its box, so the student can copy it by hand.
      dialog.dataset.copy = "refused";
      say(`This browser didn't let ExecFlow copy. The details are selected in the box: press ${isMac() ? "Cmd+C" : "Ctrl+C"} to copy them.`, "warning");
      details.focus();
      details.select();
    }
  });

  /**
   * The box is as tall as its text, so every line shows without scrolling it (a long browser string
   * wraps to more lines on a phone); the dialog's own body scrolls if the screen is shorter still.
   * Measured again when the box's width changes (a rotated phone, a resized window) and once the
   * fonts are in, which can move the wraps.
   */
  function fit() {
    details.style.height = "auto";
    details.style.height = `${details.scrollHeight + details.offsetHeight - details.clientHeight}px`;
  }
  let width = 0;
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (details.clientWidth === width) return;
      width = details.clientWidth;
      fit();
    }).observe(details);
  }

  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  openModal(dialog, copy, deps.returnTo);
  fit();
  void document.fonts?.ready.then(() => dialog.isConnected && fit());
  dialog.dataset.state = "ready";
}
