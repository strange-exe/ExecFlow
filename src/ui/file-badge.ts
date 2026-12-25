// The file-type badge as drawn: one element for the file list and the tabs. Its look comes from
// core/file-badge.ts (BADGE_LOOK, the one line to change for another look); app.css draws each look.
import { BADGE_LOOK, badgeKind, badgeWord } from "../core/file-badge";
import { h } from "./dom";

/**
 * span.file-badge: decoration (aria-hidden) beside a name that already says the extension, so an
 * icon in all but form. Its word is drawn by app.css from data-word, not held as text: the row's or
 * tab's shown words are then its name alone ("main.c", not "c main.c"), which its accessible name
 * holds (WCAG 2.5.3; axe 4.14's label-content-name-mismatch reads aria-hidden text as shown). An
 * empty data-word: a file of no known type (its room is kept).
 */
export function fileBadge(path: string, extraClass = ""): HTMLSpanElement {
  const kind = badgeKind(path);
  return h("span", {
    class: `file-badge${extraClass ? ` ${extraClass}` : ""}`,
    "aria-hidden": "true",
    "data-look": BADGE_LOOK,
    "data-kind": kind,
    "data-word": badgeWord(path),
  });
}
