import { describe, expect, it } from "vitest";
import { createModeAnnouncer, modeFromEvent, VIM_MODE_TEXT } from "./vim-status";

/** Timers run by hand: `tick(ms)` moves the clock and fires what is due. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        const id = next++;
        due.set(id, { at: now + ms, run });
        return id;
      },
      clear: (id: number) => void due.delete(id),
    },
    tick(ms: number) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.run();
      }
    },
    pending: () => due.size,
  };
}

describe("modeFromEvent", () => {
  it("reads codemirror-vim's vim-mode-change event (mode and subMode)", () => {
    expect(modeFromEvent({ mode: "normal" })).toBe("normal");
    expect(modeFromEvent({ mode: "insert" })).toBe("insert");
    expect(modeFromEvent({ mode: "replace" })).toBe("replace");
    expect(modeFromEvent({ mode: "visual" })).toBe("visual");
    expect(modeFromEvent({ mode: "visual", subMode: "linewise" })).toBe("visual line");
    expect(modeFromEvent({ mode: "visual", subMode: "blockwise" })).toBe("visual block");
    // Anything else is Normal, the mode Vim starts in.
    for (const odd of [{}, { mode: "operator" }, { mode: 3 }, null]) expect(modeFromEvent(odd as never), JSON.stringify(odd)).toBe("normal");
  });

  it("shows each mode as Vim names it", () => {
    expect(VIM_MODE_TEXT).toEqual({
      normal: "NORMAL", insert: "INSERT", visual: "VISUAL", "visual line": "VISUAL LINE", "visual block": "VISUAL BLOCK", replace: "REPLACE",
    });
  });
});

describe("createModeAnnouncer", () => {
  it("says a mode once it has settled, never the mode it starts in, and never the same mode twice", () => {
    const said: string[] = [];
    const t = fakeTimers();
    const a = createModeAnnouncer((text) => said.push(text), 500, t.timers);
    a.report("normal");
    t.tick(1000);
    expect(said, "the starting mode is shown, not said").toEqual([]);
    a.report("insert");
    t.tick(499);
    expect(said).toEqual([]);
    t.tick(1);
    expect(said).toEqual(["Insert mode"]);
    a.report("insert");
    t.tick(1000);
    expect(said, "no repeat").toEqual(["Insert mode"]);
  });

  it("says nothing for a quick round trip, and only the last of a burst", () => {
    const said: string[] = [];
    const t = fakeTimers();
    const a = createModeAnnouncer((text) => said.push(text), 500, t.timers);
    a.report("normal");
    // i, a word, Esc: back where it started before the delay.
    a.report("insert");
    t.tick(200);
    a.report("normal");
    t.tick(1000);
    expect(said).toEqual([]);
    // v, V, Ctrl+V within the delay: one announcement, of the last.
    a.report("visual");
    t.tick(100);
    a.report("visual line");
    t.tick(100);
    a.report("visual block");
    t.tick(500);
    expect(said).toEqual(["Visual block mode"]);
  });

  it("starts again after a reset (the keys turned off and on), and stops a pending announcement", () => {
    const said: string[] = [];
    const t = fakeTimers();
    const a = createModeAnnouncer((text) => said.push(text), 500, t.timers);
    a.report("normal");
    a.report("insert");
    a.reset();
    expect(t.pending()).toBe(0);
    t.tick(1000);
    expect(said).toEqual([]);
    a.report("insert");
    t.tick(1000);
    expect(said, "the first report after a reset is the starting mode").toEqual([]);
  });
});
