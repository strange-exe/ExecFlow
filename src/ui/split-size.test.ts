import { describe, expect, it } from "vitest";
import { DIVIDER, PANE_MIN, paneBounds, splitBlocked, splitColumns, SPLIT_MIN_WIDTH } from "./split-size";

describe("when the editor can split", () => {
  it("never on a phone-wide window, whatever the code area measures", () => {
    expect(splitBlocked(true, 2000)).toMatch(/at least 900 px wide/);
  });

  it("only with room for two usable panes and the divider", () => {
    expect(SPLIT_MIN_WIDTH).toBe(2 * PANE_MIN + DIVIDER);
    expect(splitBlocked(false, SPLIT_MIN_WIDTH)).toBeNull();
    expect(splitBlocked(false, SPLIT_MIN_WIDTH - 1)).toMatch(/needs 528 px for the code \(it has 527\)/);
    // 1440 px with the chart board beside the code: the code board is 579 px.
    expect(splitBlocked(false, 579)).toBeNull();
  });
});

describe("the divider's bounds", () => {
  it("keep each pane at least PANE_MIN wide, in percent of the panes' width", () => {
    const { min, max } = paneBounds(1008);
    expect(min).toBe(26);
    expect(max).toBe(74);
    expect(paneBounds(SPLIT_MIN_WIDTH)).toEqual({ min: 50, max: 50 });
  });

  it("stay sensible when the area is too narrow or not measured yet", () => {
    expect(paneBounds(0)).toEqual({ min: 50, max: 50 });
    expect(paneBounds(100_000)).toEqual({ min: 1, max: 99 });
  });

  it("turn a ratio into grid columns that can't push a pane under its content", () => {
    expect(splitColumns(40)).toBe("minmax(0, 40fr) 8px minmax(0, 60fr)");
  });
});
