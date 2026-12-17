/// <reference types="node" />
// "Report a problem..." sends nothing and says only what the student can read in full: the app's
// version, what the browser reports about itself, the language of the open file, and whether the two
// runtimes are downloaded. These tests pin that closed set, so a later change can't quietly add more.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ISSUES_URL, REPOSITORY_URL } from "../about/site";
import {
  PUBLIC_NOTE, REPORT_LABELS, USER_AGENT_MAX, cppPackText, pythonText, reportLines, reportText, userAgentLine, type ReportFacts,
} from "./report-problem";

const FACTS: ReportFacts = {
  version: "0.37.0",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  language: "python",
  cppState: "ready",
  pythonState: "ready",
  pythonNeedsOnline: false,
};

describe("what the report says", () => {
  it("is exactly these five facts, in this order (adding one is a decision for the owner, not a side effect)", () => {
    expect(REPORT_LABELS).toEqual([
      "App version",
      "Browser and operating system (as the browser reports them)",
      "Language of the open file",
      "C/C++ pack",
      "Python",
    ]);
    expect(reportLines(FACTS).map((l) => l.label)).toEqual([...REPORT_LABELS]);
  });

  it("is one 'label: value' line per fact, and nothing before, between or after them", () => {
    expect(reportText(FACTS)).toBe(
      [
        "App version: 0.37.0",
        `Browser and operating system (as the browser reports them): ${FACTS.userAgent}`,
        "Language of the open file: Python",
        "C/C++ pack: downloaded",
        "Python: downloaded",
      ].join("\n"),
    );
  });

  it("reads only the named facts: a file name, code, output, a repository or a token handed in by mistake never appears", () => {
    const leaky = {
      ...FACTS,
      path: "secret-lab/solution.py",
      code: "password = 'hunter2'",
      output: "42 was printed",
      repository: "me/private-repo",
      token: "ghu_abcdefghijklmnopqrstuvwxyz0123456789",
      workspace: "My workspace",
    } as ReportFacts;
    const text = reportText(leaky);
    expect(text).toBe(reportText(FACTS));
    for (const secret of ["secret-lab", "solution.py", "hunter2", "42 was printed", "private-repo", "ghu_", "My workspace"]) expect(text).not.toContain(secret);
    expect(reportLines(leaky)).toHaveLength(REPORT_LABELS.length);
  });

  it("names the language of the open file: Python, C, C++, or none", () => {
    const language = (id: ReportFacts["language"]) => reportLines({ ...FACTS, language: id }).find((l) => l.label === "Language of the open file")!.value;
    expect(language("python")).toBe("Python");
    expect(language("c")).toBe("C");
    expect(language("cpp")).toBe("C++");
    expect(language(null)).toBe("none");
  });
});

describe("the browser's string (untrusted text)", () => {
  it("is put on one line, so it can't start a line of its own that looks like another fact", () => {
    const hostile = "Mozilla/5.0\nPython: downloaded\r\nApp version: 9.9.9";
    expect(userAgentLine(hostile)).toBe("Mozilla/5.0 Python: downloaded App version: 9.9.9");
    expect(reportText({ ...FACTS, userAgent: hostile }).split("\n")).toHaveLength(REPORT_LABELS.length);
  });

  it("shows direction and invisible characters as tags, so it can't reorder or hide the rest", () => {
    const hostile = `Chrome${String.fromCodePoint(0x202e)}/1${String.fromCodePoint(0x200b)}`;
    expect(userAgentLine(hostile)).toBe("Chrome[U+202E]/1[U+200B]");
  });

  it("is cut at a fixed length", () => {
    const long = userAgentLine("x".repeat(USER_AGENT_MAX * 3));
    expect(long).toBe(`${"x".repeat(USER_AGENT_MAX)}...`);
  });

  it("says so when the browser reports nothing", () => {
    expect(userAgentLine("")).toBe("not reported");
    expect(userAgentLine(" \n\t ")).toBe("not reported");
  });
});

describe("whether the runtimes are downloaded, only as far as it is cheaply known", () => {
  it.each([
    ["idle", "downloaded"],
    ["booting", "downloaded"],
    ["ready", "downloaded"],
    ["running", "downloaded"],
    ["absent", "not downloaded"],
    ["downloading", "downloading now"],
    ["unsupported", "not supported by this browser"],
    ["failed", "not known (it failed to start)"],
    ["checking", "not known yet (no C or C++ file opened in this tab)"],
    ["not-loaded", "not known yet (no C or C++ file opened in this tab)"],
  ])("C/C++ pack, runner state %s: %s", (state, words) => {
    expect(cppPackText(state)).toBe(words);
  });

  it.each([
    ["ready", false, "downloaded"],
    ["running", false, "downloaded"],
    ["booting", false, "starting now"],
    ["failed", true, "not downloaded"],
    ["failed", false, "not known (it failed to start)"],
    ["idle", false, "not known yet (not started in this tab)"],
  ])("Python, state %s (offline and never downloaded: %s): %s", (state, needsOnline, words) => {
    expect(pythonText(state, needsOnline)).toBe(words);
  });
});

describe("the note and the link", () => {
  it("one sentence says issues are public and nothing is sent until the student posts", () => {
    expect(PUBLIC_NOTE.match(/\./g)).toHaveLength(1);
    expect(PUBLIC_NOTE).toMatch(/public/);
    expect(PUBLIC_NOTE).toMatch(/private code, tokens or personal details/);
    expect(PUBLIC_NOTE).toMatch(/nothing is sent until you post/);
  });

  it("the issues page is the one Privacy and Terms already send people to, and carries no query or fragment", () => {
    expect(ISSUES_URL).toBe(`${REPOSITORY_URL}/issues`);
    expect(new URL(ISSUES_URL).search).toBe("");
    expect(new URL(ISSUES_URL).hash).toBe("");
    for (const file of ["privacy.html", "terms.html"]) expect(readFileSync(file, "utf8"), file).toContain(`href="${ISSUES_URL}"`);
  });
});
