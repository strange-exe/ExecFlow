// The Python console's typing rules (console-view.ts), kept apart so they can be tested without a
// page: how an unfinished block continues, when a block ends, how an input is echoed into the log,
// what counts as trying to install a package, and this session's history (never stored).

/** The indentation of a new line after an incomplete input: the last line's, one level deeper after a colon. */
export function nextIndent(text: string): string {
  const last = text.slice(text.lastIndexOf("\n") + 1);
  const indent = /^[ \t]*/.exec(last)![0];
  // A trailing comment doesn't hide the colon ("for i in r:  # loop").
  const code = last.replace(/#.*$/, "").trimEnd();
  return code.endsWith(":") ? indent + "    " : indent;
}

/**
 * The text to give Python. A last line of spaces only becomes empty: in Python's REPL an empty
 * line ends a block, and the continuation's own indentation must not keep it open.
 */
export function toPush(text: string): string {
  const cut = text.lastIndexOf("\n") + 1;
  return /^[ \t]*$/.test(text.slice(cut)) ? text.slice(0, cut) : text;
}

/** An input as the log shows it: ">>> " before its first line, "... " before the others. */
export function echoText(source: string): string {
  return source.split("\n").map((line, i) => `${i === 0 ? ">>>" : "..."} ${line}`).join("\n") + "\n";
}

/**
 * Whether an input tries to install a package (pip, %pip, !pip, python -m pip, micropip): the
 * console then says in one sentence that it can't. Lines that only mention pip don't count.
 */
export function installAttempt(source: string): boolean {
  return source.split("\n").some((line) => {
    const s = line.trim();
    return /^[!%]?pip3?\s+\w/.test(s) || /^python3?\s+-m\s+pip\b/.test(s) || /^(?:import\s+micropip\b|from\s+micropip\s+import\b)/.test(s) || /^(?:await\s+)?micropip\./.test(s);
  });
}

/** This session's inputs for Up and Down (in memory only: a reload or Restart console keeps nothing on disk). */
export class ConsoleHistory {
  private items: string[] = [];
  /** Where Up and Down are in the list (items.length: past the newest, at the draft). */
  private at = 0;
  /** What was being typed before Up was first pressed. */
  private draft = "";
  static readonly MAX = 500;

  add(input: string): void {
    if (input.trim() && this.items[this.items.length - 1] !== input) {
      this.items.push(input);
      if (this.items.length > ConsoleHistory.MAX) this.items.shift();
    }
    this.at = this.items.length;
    this.draft = "";
  }

  /** The input before the one shown (`current` is what the field holds), or null at the oldest. */
  up(current: string): string | null {
    if (this.at === 0) return null;
    if (this.at === this.items.length) this.draft = current;
    return this.items[--this.at];
  }

  /** The input after the one shown, the draft after the newest, or null when already at the draft. */
  down(_current: string): string | null {
    if (this.at >= this.items.length) return null;
    this.at++;
    return this.at === this.items.length ? this.draft : this.items[this.at];
  }
}
