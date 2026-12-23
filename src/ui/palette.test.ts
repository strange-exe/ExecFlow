import { describe, expect, it, vi } from "vitest";
import { EXAMPLES, freeName } from "./examples";
import { buildCommands, FILES_IDLE, matchFile, matchText, results, type PaletteApi, type PaletteCommand } from "./palette-model";
import { keyParts, shortcutGroups, shortcutKeys } from "./shortcuts";
import { DEFAULT_SETTINGS } from "./settings";

function api(over: Partial<Omit<PaletteApi, "act">> & { act?: Partial<PaletteApi["act"]> } = {}): PaletteApi {
  let settings = { ...DEFAULT_SETTINGS };
  const act = new Proxy({} as PaletteApi["act"], { get: (_t, name: string) => over.act?.[name as keyof PaletteApi["act"]] ?? vi.fn() });
  return {
    mac: false,
    fileOpen: () => true,
    running: () => false,
    python: () => true,
    connected: () => false,
    canWrite: () => true,
    explainReadOnly: () => false,
    files: () => [],
    openPaths: () => [],
    activePath: () => null,
    view: () => null,
    settings: { get: () => ({ ...settings }), update: (p) => (settings = { ...settings, ...p }) },
    notice: { show: vi.fn() },
    widthItems: () => [],
    board: () => null,
    fullScreen: () => null,
    ...over,
    act,
  };
}

const ids = (list: readonly PaletteCommand[]) => list.map((c) => c.id);
/** Where a command was asked for from (unit tests run without a DOM). */
const OPENER = {} as HTMLElement;
/** Cut, Copy and Select all show the code menu's own keycaps (code-menu.ts): keys every text field has, not Shortcuts rows. */
const TEXT_FIELD_KEYS = new Set(["cut", "copy", "select-all"]);

describe("matchText", () => {
  it("ranks a start of the label, then a word start, then a substring, then initials", () => {
    expect(matchText("Run the open file", "run")!.score).toBe(420);
    expect(matchText("Run the open file", "ru")!.score).toBe(400);
    expect(matchText("Close the open file", "open")).toEqual({ score: 320, hits: [{ start: 10, end: 14 }] });
    expect(matchText("Close the open file", "ope")!.score).toBe(300);
    expect(matchText("Comment or uncomment the line", "omment")!.score).toBe(200);
    expect(matchText("New from example...", "nfe")).toEqual({ score: 100, hits: [{ start: 0, end: 1 }, { start: 4, end: 5 }, { start: 9, end: 10 }] });
  });

  it("matches every typed word anywhere, in any order, and ignores case and extra spaces", () => {
    expect(matchText("Close the open file", "  FILE   close ")!.hits).toEqual([{ start: 0, end: 5 }, { start: 15, end: 19 }]);
    expect(matchText("Close the open file", "file save")).toBeNull();
  });

  it("matches the extra words without drawing them, and nothing typed matches everything", () => {
    expect(matchText("Change the colour theme...", "color", "color dark light")).toEqual({ score: 50, hits: [] });
    expect(matchText("Change the colour theme...", "color")).toBeNull();
    expect(matchText("Anything", "")).toEqual({ score: 0, hits: [] });
    expect(matchText("Anything", "x")).toBeNull();
    // One letter is never read as initials.
    expect(matchText("New file", "f")!.score).toBe(300);
    // A whole word ranks above the start of a longer word.
    expect(matchText("Go to a line", "line")!.score).toBeGreaterThan(matchText("Capture snippet of the selected lines...", "line")!.score);
  });

  it("files: the name counts before the folders, and hits are drawn on the name only", () => {
    expect(matchFile("labs/week1/main.py", "main")).toEqual({ score: 430, hits: [{ start: 0, end: 4 }] });
    expect(matchFile("labs/week1/main.py", "week")).toEqual({ score: 290, hits: [] });
    expect(matchFile("labs/week1/main.py", "zzz")).toBeNull();
  });
});

describe("the commands", () => {
  it("Save as PDF... is there with or without a file open, found by print and pdf, and hands its opener on", () => {
    const savePdf = vi.fn();
    for (const fileOpen of [true, false]) {
      const list = buildCommands(api({ fileOpen: () => fileOpen, act: { savePdf } }));
      const command = list.find((c) => c.id === "save-pdf")!;
      expect(command, `file open: ${fileOpen}`).toMatchObject({ label: "Save as PDF...", group: "Files" });
      command.run(OPENER);
    }
    expect(savePdf).toHaveBeenCalledTimes(2);
    expect(savePdf).toHaveBeenCalledWith(OPENER);
    const commands = buildCommands(api());
    for (const query of ["pdf", "print", "save as"]) {
      const first = results(`>${query}`, [], [], null, commands).groups[0].options[0];
      expect(first.kind === "command" && first.command.id, query).toBe("save-pdf");
    }
  });

  it("Share a link to the open file... needs a file open, is found by share, link and gist, and hands its opener on", () => {
    const share = vi.fn();
    expect(ids(buildCommands(api({ fileOpen: () => false })))).not.toContain("share");
    const commands = buildCommands(api({ act: { share } }));
    const command = commands.find((c) => c.id === "share")!;
    expect(command).toMatchObject({ label: "Share a link to the open file...", group: "Files" });
    command.run(OPENER);
    expect(share).toHaveBeenCalledWith(OPENER);
    for (const query of ["share", "gist"]) {
      const first = results(`>${query}`, [], [], null, commands).groups[0].options[0];
      expect(first.kind === "command" && first.command.id, query).toBe("share");
    }
  });

  it("Report a problem... is a Help command with no key, there with or without a file, found by bug, issue and feedback, and hands its opener on", () => {
    const reportProblem = vi.fn();
    for (const fileOpen of [true, false]) {
      const command = buildCommands(api({ fileOpen: () => fileOpen, act: { reportProblem } })).find((c) => c.id === "report-problem")!;
      expect(command, `file open: ${fileOpen}`).toMatchObject({ label: "Report a problem...", group: "Help" });
      // Owner's rule: no keyboard shortcut for it.
      expect(command.keys).toBeUndefined();
      command.run(OPENER);
    }
    expect(reportProblem).toHaveBeenCalledTimes(2);
    expect(reportProblem).toHaveBeenCalledWith(OPENER);
    const commands = buildCommands(api());
    for (const query of ["report", "bug", "issue", "feedback"]) {
      const first = results(`>${query}`, [], [], null, commands).groups[0].options[0];
      expect(first.kind === "command" && first.command.id, query).toBe("report-problem");
    }
    // "problem" is also a word of Go to the next problem and Show the problems: it finds all three.
    const found = results(">problem", [], [], null, commands).groups[0].options.map((o) => o.kind === "command" && o.command.id);
    expect(found).toContain("report-problem");
    // Listed under Help with nothing typed, after the keyboard shortcuts.
    const help = results(">", [], [], null, commands).groups.find((g) => g.title === "Help")!;
    expect(help.options.map((o) => o.kind === "command" && o.command.id)).toEqual(["shortcuts", "report-problem"]);
  });

  it("lists editor commands only with a file shown, and Stop instead of Run while a program runs", () => {
    const none = ids(buildCommands(api({ fileOpen: () => false })));
    expect(none).not.toContain("gotoLine");
    expect(none).not.toContain("capture");
    expect(none).toContain("run");
    expect(none).toContain("examples");
    const file = ids(buildCommands(api()));
    for (const id of ["gotoLine", "find", "replace", "selectNext", "selectAllMatches", "addCursorAbove", "fold", "unfoldAll", "comment", "cut", "copy", "select-all", "capture"]) {
      expect(file, id).toContain(id);
    }
    const running = ids(buildCommands(api({ running: () => true })));
    expect(running).toContain("stop");
    expect(running).not.toContain("run");
    expect(running).not.toContain("restart-python");
  });

  it("offers Run with steps for an open C or C++ file only, not while a program runs, with no shortcut", () => {
    const runSteps = vi.fn();
    const find = (path: string | null, running = false) => buildCommands(api({ activePath: () => path, running: () => running, act: { runSteps } })).find((c) => c.id === "run-steps");
    for (const path of ["lab/main.c", "a.cpp", "b.cc", "c.cxx"]) expect(find(path), path).toBeDefined();
    for (const path of ["main.py", "util.h", "notes.txt", null]) expect(find(path), String(path)).toBeUndefined();
    expect(find("main.c", true)).toBeUndefined();
    const command = find("main.c")!;
    expect(command.label).toBe("Run with steps");
    expect(command.group).toBe("Run");
    expect(command.keys).toBeUndefined();
    command.run(OPENER);
    expect(runSteps).toHaveBeenCalledOnce();
  });

  it("offers Run with steps and values beside it, for the same files, as its own command (Run with steps stays without values)", () => {
    const runSteps = vi.fn();
    const runStepsValues = vi.fn();
    const list = (path: string | null, running = false) => buildCommands(api({ activePath: () => path, running: () => running, act: { runSteps, runStepsValues } }));
    const find = (path: string | null, running = false) => list(path, running).find((c) => c.id === "run-steps-values");
    for (const path of ["lab/main.c", "a.cpp"]) expect(find(path), path).toBeDefined();
    for (const path of ["main.py", "util.h", null]) expect(find(path), String(path)).toBeUndefined();
    expect(find("main.c", true)).toBeUndefined();
    const ordered = ids(list("main.c"));
    expect(ordered.indexOf("run-steps-values")).toBe(ordered.indexOf("run-steps") + 1);
    const command = find("main.c")!;
    expect(command.label).toBe("Run with steps and values");
    expect(command.group).toBe("Run");
    expect(command.keys).toBeUndefined();
    command.run(OPENER);
    expect(runStepsValues).toHaveBeenCalledOnce();
    expect(runSteps).not.toHaveBeenCalled();
    list("main.c").find((c) => c.id === "run-steps")!.run(OPENER);
    expect(runSteps).toHaveBeenCalledOnce();
    expect(runStepsValues).toHaveBeenCalledOnce();
  });

  it("offers the boards' layout from 1100 px only, each named by what it will do, and Full screen where the browser can", () => {
    const none = ids(buildCommands(api()));
    for (const id of ["chart-board", "output-place", "focus-code", "full-screen"]) expect(none, id).not.toContain(id);
    const label = (list: readonly PaletteCommand[], id: string) => list.find((c) => c.id === id)?.label;
    const start = buildCommands(api({ board: () => ({ chartShown: true, beside: false, focus: false }), fullScreen: () => ({ on: false }) }));
    expect([label(start, "chart-board"), label(start, "output-place"), label(start, "focus-code"), label(start, "full-screen")]).toEqual([
      "Hide the flowchart", "Put the output beside the code", "Focus code", "Full screen",
    ]);
    const after = buildCommands(api({ board: () => ({ chartShown: false, beside: true, focus: true }), fullScreen: () => ({ on: true }) }));
    expect([label(after, "chart-board"), label(after, "output-place"), label(after, "focus-code"), label(after, "full-screen")]).toEqual([
      "Show the flowchart", "Put the output below the code", "Leave focus code", "Exit full screen",
    ]);
    // Focus code shows its key, the one the Shortcuts list names; each command runs its own action.
    expect(start.find((c) => c.id === "focus-code")!.keys).toBe(shortcutKeys(false).focusCode);
    const acts = { toggleChart: vi.fn(), toggleBeside: vi.fn(), toggleFocus: vi.fn(), toggleFullScreen: vi.fn() };
    const list = buildCommands(api({ board: () => ({ chartShown: true, beside: false, focus: false }), fullScreen: () => ({ on: false }), act: acts }));
    for (const id of ["chart-board", "output-place", "focus-code", "full-screen"]) list.find((c) => c.id === id)!.run(OPENER);
    for (const f of Object.values(acts)) expect(f).toHaveBeenCalledTimes(1);
    // Found by the words a student would type.
    for (const [query, id] of [["full screen", "full-screen"], ["zen", "focus-code"], ["side by side", "output-place"], ["hide flowchart", "chart-board"]] as const) {
      const first = results(`>${query}`, [], [], null, start).groups[0].options[0];
      expect(first.kind === "command" && first.command.id, query).toBe(id);
    }
  });

  it("offers History only to the Developer profile with a repository connected; a Learner's list is unchanged", () => {
    const developer = (connected: boolean, history = vi.fn()) => {
      const a = api({ connected: () => connected, act: { history } });
      a.settings.update({ profile: "developer" });
      return a;
    };
    // Learner, connected or not: exactly the commands it had before History existed.
    const learnerConnected = ids(buildCommands(api({ connected: () => true })));
    expect(learnerConnected).not.toContain("history");
    expect(ids(buildCommands(api()))).not.toContain("history");
    expect(ids(buildCommands(developer(false)))).not.toContain("history");
    const history = vi.fn();
    const list = buildCommands(developer(true, history));
    const command = list.find((c) => c.id === "history")!;
    expect(command).toMatchObject({ label: "History of this branch...", group: "GitHub" });
    // Developer adds History and, connected or not, the Python console (its own test below).
    expect(ids(list).filter((id) => !learnerConnected.includes(id))).toEqual(["python-console", "history"]);
    command.run(OPENER);
    expect(history).toHaveBeenCalledWith(OPENER);
  });

  it("offers the Python console only to the Developer profile; a Learner's list is unchanged", () => {
    const learner = ids(buildCommands(api()));
    expect(learner).not.toContain("python-console");
    const pythonConsole = vi.fn();
    const a = api({ act: { pythonConsole } });
    a.settings.update({ profile: "developer" });
    const list = buildCommands(a);
    const command = list.find((c) => c.id === "python-console")!;
    expect(command).toMatchObject({ label: "Open the Python console", group: "Run" });
    // Developer adds the console and nothing else (not connected, so no History either).
    expect(ids(list).filter((id) => !learner.includes(id))).toEqual(["python-console"]);
    command.run(OPENER);
    expect(pythonConsole).toHaveBeenCalledTimes(1);
  });

  it("offers Connect or Sync now by the connection, and the settings toggles name what they will do", () => {
    expect(ids(buildCommands(api()))).toContain("connect");
    expect(ids(buildCommands(api({ connected: () => true })))).toEqual(expect.arrayContaining(["sync", "sync-message", "auto-sync"]));
    expect(ids(buildCommands(api()))).not.toContain("sync-message");
    const withMessage = vi.fn();
    buildCommands(api({ connected: () => true, act: { syncWithMessage: withMessage } })).find((c) => c.id === "sync-message")!.run(OPENER);
    expect(withMessage).toHaveBeenCalledWith(OPENER);
    const a = api();
    const wrap = () => buildCommands(a).find((c) => c.id === "wrap")!;
    expect(wrap().label).toBe("Turn line wrapping on");
    wrap().run(OPENER);
    expect(a.settings.get().lineWrapping).toBe(true);
    expect(wrap().label).toBe("Turn line wrapping off");
    // A confirmation: brief, so it goes by itself (notice.ts).
    expect(a.notice.show).toHaveBeenCalledWith("Line wrapping is on.", { tone: "info", brief: true });
  });

  it("a read-only tab explains instead of changing the text, as the menus do", () => {
    const explain = vi.fn(() => true);
    const view = { focus: vi.fn(), dispatch: vi.fn(), state: { replaceSelection: vi.fn() } };
    const a = api({ explainReadOnly: explain, canWrite: () => false, view: () => view as unknown as ReturnType<PaletteApi["view"]> });
    for (const id of ["comment", "moveLineUp", "undo", "cut"]) {
      explain.mockClear();
      buildCommands(a).find((c) => c.id === id)!.run(OPENER);
      expect(explain, id).toHaveBeenCalledTimes(1);
    }
    expect(view.dispatch).not.toHaveBeenCalled();
  });

  it("shows the keys of the Shortcuts list: every key a command shows is a row's key", () => {
    for (const mac of [false, true]) {
      const combos = new Set(shortcutGroups(mac).flatMap((g) => g.rows.flatMap(([keys]) => keyParts(keys).flatMap((p) => (p.caps ? [p.caps.join(" ")] : [])))));
      for (const c of buildCommands(api({ mac }))) {
        if (!c.keys || TEXT_FIELD_KEYS.has(c.id)) continue;
        for (const p of keyParts(c.keys)) if (p.caps) expect(combos.has(p.caps.join(" ")), `${c.label}: ${c.keys}`).toBe(true);
      }
    }
    expect(buildCommands(api()).find((c) => c.id === "gotoLine")!.keys).toBe(shortcutKeys(false).gotoLine);
  });

  it("every command id is unique", () => {
    const list = ids(buildCommands(api({ connected: () => true, running: () => false })));
    expect(new Set(list).size).toBe(list.length);
  });
});

describe("results", () => {
  const files = ["main.py", "calc.py", "labs/week1/main.c", "labs/notes.txt"].map((path) => ({ path, opaque: false }));
  const commands = buildCommands(api());

  it("nothing typed: the open files first, then the rest, then every command by group", () => {
    const r = results("", files, ["calc.py"], "calc.py", commands);
    expect(r.commandsOnly).toBe(false);
    expect(r.groups.map((g) => g.title)).toEqual(["Files", "Commands"]);
    expect(r.groups[0].options.map((o) => (o.kind === "file" ? `${o.path}${o.current ? "*" : ""}` : ""))).toEqual(["calc.py*", "main.py", "labs/week1/main.c", "labs/notes.txt"]);
    expect(r.groups[1].options).toHaveLength(commands.length);
  });

  it("caps the idle file list and says how many more there are", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ path: `f${i}.py`, opaque: false }));
    const r = results("", many, [], null, []);
    expect(r.groups[0].options).toHaveLength(FILES_IDLE);
    expect(r.moreFiles).toBe(25 - FILES_IDLE);
  });

  it("a leading > keeps to the commands, grouped while nothing more is typed", () => {
    const r = results(">", files, [], null, commands);
    expect(r.commandsOnly).toBe(true);
    expect(r.groups.map((g) => g.title)).toEqual(["Run", "Files", "Code", "View", "Settings", "GitHub", "Help"]);
    const typed = results(">line", files, [], null, commands);
    expect(typed.groups.map((g) => g.title)).toEqual(["Commands"]);
    expect(typed.groups[0].options[0].kind === "command" && typed.groups[0].options[0].command.id).toBe("gotoLine");
  });

  it("typing finds files by name first, then matching commands", () => {
    const r = results("main", files, [], null, commands);
    expect(r.groups[0].options.map((o) => (o.kind === "file" ? o.path : ""))).toEqual(["main.py", "labs/week1/main.c"]);
    expect(results("zzzz", files, [], null, commands).count).toBe(0);
  });
});

describe("the examples", () => {
  it("three short programs per language, each named for its language, with a one-line description", () => {
    const by = (lang: string) => EXAMPLES.filter((e) => e.lang === lang);
    expect([by("python").length, by("c").length, by("cpp").length]).toEqual([3, 3, 3]);
    const ext = { python: ".py", c: ".c", cpp: ".cpp" } as const;
    for (const e of EXAMPLES) {
      expect(e.name.endsWith(ext[e.lang]), e.name).toBe(true);
      expect(e.about.length, e.name).toBeLessThan(90);
      expect(e.code.endsWith("\n"), e.name).toBe(true);
      // ASCII only, so nothing invisible or direction-changing hides in an example.
      expect(/^[\x09\x0a\x20-\x7e]*$/.test(e.code), e.name).toBe(true);
      expect(e.code.split("\n").length, e.name).toBeLessThan(45);
    }
    expect(new Set(EXAMPLES.map((e) => e.name)).size).toBe(EXAMPLES.length);
    // C keeps its own backslashes (String.raw): "\n" is two characters in the program.
    expect(EXAMPLES.find((e) => e.name === "arrays.c")!.code).toContain(String.raw`printf("Sum: %d\n", sum);`);
  });

  it("takes a free name: the example's own, else name-2, name-3 (as storage compares names)", () => {
    const taken = new Set(["arrays.c", "arrays-2.c", "readme"]);
    expect(freeName("structs.c", (p) => taken.has(p.toLowerCase()))).toBe("structs.c");
    expect(freeName("Arrays.c", (p) => taken.has(p.toLowerCase()))).toBe("Arrays-3.c");
    expect(freeName("readme", (p) => taken.has(p))).toBe("readme-2");
  });
});
