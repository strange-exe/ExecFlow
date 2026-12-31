// The production build ships minified, never readable (the owner's rule, 2026-12-31): its HTML, CSS
// and our own JavaScript are minified, asset names are content hashes, and no source map is
// published. This reads the folder `vite preview` serves, the same files Cloudflare Pages deploys.
// The runtimes copied in whole (Clang, Pyodide, the flowchart grammars) are other projects' own
// distributions and are left as they ship.
import { test, expect } from "@playwright/test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const OUT = process.env.PW_OUTDIR ?? "dist";
const VENDORED = new Set(["clang", "pyodide", "flowchart", "media", "icons"]);

function files(dir = OUT): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (!statSync(p).isDirectory()) return [p];
    return dir === OUT && VENDORED.has(name) ? [] : files(p);
  });
}
const rel = (p: string) => relative(OUT, p).replace(/\\/g, "/");
const read = (p: string) => readFileSync(p, "utf8");
/** Text whose line breaks and spaces are content, so they stay: code samples, form text, JSON-LD. */
const withoutPreserved = (html: string) =>
  html.replace(/<pre[\s>][\s\S]*?<\/pre>/g, "").replace(/<textarea[\s>][\s\S]*?<\/textarea>/g, "").replace(/<script type="?application\/ld\+json"?>[\s\S]*?<\/script>/g, "");

test.describe("the production build", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "reads files, not a page: once is enough");

  test("every page's HTML is minified: no comments, no indentation", () => {
    const pages = files().filter((p) => p.endsWith(".html"));
    expect(pages.length).toBeGreaterThan(10);
    const readable = pages.filter((p) => {
      const html = withoutPreserved(read(p));
      return html.includes("<!--") || /\n[ \t]+</.test(html);
    });
    expect(readable.map(rel), "pages shipped as written").toEqual([]);
  });

  test("CSS is minified, and our own scripts outside the bundle are too, under hashed names", () => {
    const css = files().filter((p) => p.endsWith(".css"));
    expect(css.length).toBeGreaterThan(0);
    expect(files().map(rel).filter((p) => p.endsWith("-boot.js")), "boot scripts by their source names").toEqual([]);
    // The two boot scripts (public/theme-boot.js, public/about-boot.js), each page pointing at them.
    const boot = files().filter((p) => rel(p).startsWith("assets/b/"));
    expect(boot.length).toBe(2);
    for (const page of ["index.html", "about.html", "python.html", "404.html"]) {
      const srcs = [...read(join(OUT, page)).matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
      expect(srcs.length, page).toBeGreaterThan(0);
      for (const src of srcs) expect(boot.map((p) => `/${rel(p)}`), `${page}: ${src}`).toContain(src);
    }
    const readable = [...css, ...boot].filter((p) => {
      const text = read(p);
      return /\n[ \t]+\S/.test(text) || text.includes("/*") || /(^|\n)\s*\/\//.test(text);
    });
    expect(readable.map(rel), "files shipped as written").toEqual([]);
  });

  test("assets have hashed names and no source map is published", () => {
    const all = files();
    expect(all.filter((p) => p.endsWith(".map")).map(rel), "source maps").toEqual([]);
    const linked = all.filter((p) => /\.(js|css)$/.test(p) && /sourceMappingURL=/.test(read(p)));
    expect(linked.map(rel), "files pointing at a source map").toEqual([]);
    const named = all.map(rel).filter((p) => p.startsWith("assets/") && /\.(js|css)$/.test(p) && !/^assets\/([wb]\/)?[\w-]{8}\.(js|css)$/.test(p));
    expect(named, "assets named after their source").toEqual([]);
  });
});
