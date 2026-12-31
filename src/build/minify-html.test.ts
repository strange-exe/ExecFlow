import { describe, expect, it } from "vitest";
import { minifyHtml } from "./minify-html";

describe("minifyHtml", () => {
  it("drops comments and the line breaks and indentation between tags", () => {
    const html = "<!doctype html>\n<html>\n  <head>\n    <!-- a note -->\n    <title>T</title>\n  </head>\n</html>\n";
    expect(minifyHtml(html)).toBe("<!doctype html> <html> <head> <title>T</title> </head> </html>");
  });

  it("keeps one space wherever the source had whitespace, so text and inline boxes render the same", () => {
    expect(minifyHtml("<p>Runs on your\n      own device</p>\n<a>one</a>\n<a>two</a>")).toBe("<p>Runs on your own device</p> <a>one</a> <a>two</a>");
  });

  it("leaves whitespace on a single line alone", () => {
    const line = '<li><span class="src">    if n % 2 == 0:</span></li>';
    expect(minifyHtml(line)).toBe(line);
  });

  it("never touches pre, textarea, script or style content", () => {
    const pre = '<pre class="ex-code">for i in range(3):\n    print(i)\n<!-- not a comment here --></pre>';
    const area = "<textarea>a\n  b</textarea>";
    const ld = '<script type="application/ld+json">{\n  "a": 1\n}</script>';
    const style = "<style>\n  p { color: red; }\n</style>";
    expect(minifyHtml(`<div>\n  ${pre}\n  ${area}\n  ${ld}\n  ${style}\n</div>`)).toBe(`<div> ${pre} ${area} ${ld} ${style} </div>`);
  });

  it("keeps a quoted attribute value exactly, line breaks included, and tidies the tag around it", () => {
    const html = '<meta\n    name="description"\n    content="line one\n  line two" />';
    expect(minifyHtml(html)).toBe('<meta name="description" content="line one\n  line two" />');
  });

  it("keeps a > inside a quoted value from ending the tag", () => {
    const html = '<a title="a > b\n c"\n  href="/x">go</a>';
    expect(minifyHtml(html)).toBe('<a title="a > b\n c" href="/x">go</a>');
  });

  it("is stable: minifying twice changes nothing more", () => {
    const once = minifyHtml("<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>\n");
    expect(minifyHtml(once)).toBe(once);
  });

  it("refuses markup it cannot read rather than guess", () => {
    expect(() => minifyHtml("<pre>never closed")).toThrow(/pre/);
    expect(() => minifyHtml("<!-- never closed")).toThrow(/comment/);
  });
});
