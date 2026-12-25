import { describe, expect, it } from "vitest";
import { openTakesFocus } from "./open-focus";

describe("openTakesFocus (a file that finishes opening, and where focus is then)", () => {
  it("takes focus when focus stayed where the open started, or sits nowhere in particular", () => {
    expect(openTakesFocus(true, "other")).toBe(true);
    // Enter on a search result: focus stays in the search field, and the code takes it.
    expect(openTakesFocus(true, "typing")).toBe(true);
    expect(openTakesFocus(false, "other")).toBe(true);
    expect(openTakesFocus(false, "none")).toBe(true);
  });

  it("leaves focus where the student moved it: a dialog or a text field", () => {
    expect(openTakesFocus(false, "dialog")).toBe(false);
    expect(openTakesFocus(false, "typing")).toBe(false);
  });

  it("never closes an open menu, even one opened before the open began (offline.spec WebKit, 2026-12-25)", () => {
    // A starter's file starts opening only after storage answers; a menu opened meanwhile holds the
    // focus the open then records as its start, so "focus stayed" was true and the menu shut.
    expect(openTakesFocus(true, "menu")).toBe(false);
    expect(openTakesFocus(false, "menu")).toBe(false);
  });
});
