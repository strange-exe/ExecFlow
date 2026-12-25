// WCAG 2.5.3 Label in Name, as axe-core 4.14's label-content-name-mismatch reads it: the words a
// control shows, in order and next to each other, are among the words of its accessible name.
// Case is ignored, and so are punctuation, symbols and anything in parentheses. Used by the unit
// tests of the names the app builds (the browser checks run axe itself).

/** The words of `text` as the check compares them. */
export function nameWords(text: string): string[] {
  let s = text.normalize("NFKD").toLowerCase();
  for (let before = ""; before !== s; ) {
    before = s;
    s = s.replace(/\([^()]*\)/g, "");
  }
  return s.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
}

/** True when every word `shown` has appears, in order and side by side, in `name`. */
export function labelInName(shown: string, name: string): boolean {
  const want = nameWords(shown);
  if (!want.length) return true;
  const have = nameWords(name);
  for (let i = 0; i + want.length <= have.length; i++) {
    if (want.every((w, j) => have[i + j] === w)) return true;
  }
  return false;
}
