/**
 * Minifies the site's own built HTML (the owner's rule, 2026-12-31: ship minified, never readable),
 * run on every page in the build by the minifyOutput plugin in vite.config.ts.
 *
 * Deliberately small, for markup we write ourselves: it drops comments and turns every run of
 * whitespace that holds a line break into one space. One space renders the same as the run it
 * replaces wherever white-space is normal, so text and inline boxes keep their gaps. It never
 * touches what a line break means: the content of pre, textarea, script and style, a quoted
 * attribute value, or whitespace that stays on one line (the About page's indented code lines).
 * Anything it cannot read (an unclosed comment, element, tag or quote) throws, failing the build,
 * rather than shipping a guess. A general-purpose minifier was weighed and set aside: the one in
 * common use had eight open advisories, none fixed, on 2026-12-31.
 */
const RAW = /^<(pre|textarea|script|style)\b/i;
const TAG_START = /^<[A-Za-z!/]/;

/** The index of the > that ends the tag starting at `from`, skipping quoted attribute values. */
function tagEnd(html: string, from: number): number {
  for (let j = from + 1; j < html.length; j++) {
    const ch = html[j];
    if (ch === '"' || ch === "'") {
      const close = html.indexOf(ch, j + 1);
      if (close < 0) throw new Error(`minifyHtml: a quoted value at ${j} is never closed.`);
      j = close;
    } else if (ch === ">") return j;
  }
  throw new Error(`minifyHtml: the tag at ${from} is never closed.`);
}

/** A tag with the line breaks between its attributes folded; quoted values kept exactly. */
const tidyTag = (tag: string) =>
  tag
    .split(/("[^"]*"|'[^']*')/)
    .map((part, k) => (k % 2 ? part : part.replace(/\s*\n\s*/g, " ")))
    .join("");

export function minifyHtml(html: string): string {
  let out = "";
  let space = false;
  const emit = (s: string) => {
    if (space && out !== "") out += " ";
    space = false;
    out += s;
  };
  const text = (s: string) =>
    s.split(/\s*\n\s*/).forEach((part, k) => {
      if (k > 0) space = true;
      if (part) emit(part);
    });

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      text(html.slice(i));
      break;
    }
    if (lt > i) text(html.slice(i, lt));
    const rest = html.slice(lt, lt + 16);
    if (rest.startsWith("<!--")) {
      const close = html.indexOf("-->", lt + 4);
      if (close < 0) throw new Error(`minifyHtml: a comment at ${lt} is never closed.`);
      i = close + 3;
      continue;
    }
    if (!TAG_START.test(rest)) {
      text("<");
      i = lt + 1;
      continue;
    }
    const end = tagEnd(html, lt);
    emit(tidyTag(html.slice(lt, end + 1)));
    i = end + 1;
    const raw = RAW.exec(rest);
    if (raw) {
      const name = raw[1].toLowerCase();
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      if (close < 0) throw new Error(`minifyHtml: the <${name}> at ${lt} is never closed.`);
      const closeEnd = tagEnd(html, close);
      emit(html.slice(i, closeEnd + 1));
      i = closeEnd + 1;
    }
  }
  return out;
}
