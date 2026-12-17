import { describe, expect, it } from "vitest";
import type { SyncPhase } from "./sync-status";
import { createLeaveGuard, syncOnLeave, warnOnLeave, type LeaveState } from "./sync-leave";

const healthy: LeaveState = { connected: true, writer: true, unsynced: 2, phase: "unsynced", autoSync: true };

describe("syncing on the way out", () => {
  it("only a connected writer tab with changes GitHub doesn't have and a way to sync", () => {
    expect(syncOnLeave(healthy)).toBe(true);
    expect(syncOnLeave({ ...healthy, phase: "conflict" })).toBe(true);
    expect(syncOnLeave({ ...healthy, unsynced: 0 })).toBe(false);
    expect(syncOnLeave({ ...healthy, connected: false, phase: "not-connected" })).toBe(false);
    expect(syncOnLeave({ ...healthy, writer: false })).toBe(false);
    expect(syncOnLeave({ ...healthy, phase: "needs-token" })).toBe(false);
  });
});

describe("the leave warning", () => {
  it("doesn't show while the changes are on their way: the sync on leaving can still take them", () => {
    expect(warnOnLeave(healthy)).toBe(false);
    expect(warnOnLeave({ ...healthy, phase: "synced", unsynced: 0 })).toBe(false);
    expect(warnOnLeave({ ...healthy, phase: "conflict", unsynced: 0 })).toBe(false);
  });

  it("shows when a sync couldn't be completed and changes aren't on GitHub", () => {
    const stuck: SyncPhase[] = ["failed", "waiting", "offline", "needs-token", "needs-choice", "syncing"];
    for (const phase of stuck) expect(warnOnLeave({ ...healthy, phase }), phase).toBe(true);
    // Automatic sync is off: nothing would try on the way out.
    expect(warnOnLeave({ ...healthy, autoSync: false })).toBe(true);
  });

  it("never for a workspace that isn't connected, a read-only tab, or nothing unsynced", () => {
    for (const phase of ["failed", "offline", "needs-token", "unsynced"] as SyncPhase[]) {
      expect(warnOnLeave({ ...healthy, phase, connected: false })).toBe(false);
      expect(warnOnLeave({ ...healthy, phase, writer: false })).toBe(false);
      expect(warnOnLeave({ ...healthy, phase, unsynced: 0 })).toBe(false);
      expect(warnOnLeave({ ...healthy, phase, autoSync: false, writer: false })).toBe(false);
    }
    expect(warnOnLeave({ ...healthy, phase: "not-connected", connected: false, autoSync: false })).toBe(false);
  });
});

describe("the beforeunload listener", () => {
  function target() {
    const t = new EventTarget();
    let listeners = 0;
    const add = t.addEventListener.bind(t);
    const remove = t.removeEventListener.bind(t);
    t.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, o?: AddEventListenerOptions | boolean) => {
      if (type === "beforeunload") listeners++;
      add(type, fn, o);
    };
    t.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, o?: EventListenerOptions | boolean) => {
      if (type === "beforeunload") listeners--;
      remove(type, fn, o);
    };
    const unload = () => {
      const e = new Event("beforeunload", { cancelable: true });
      t.dispatchEvent(e);
      return e.defaultPrevented;
    };
    return { t, count: () => listeners, unload };
  }

  it("is there only while the warning holds (so the page stays eligible for the back/forward cache)", () => {
    const { t, count, unload } = target();
    let risk = false;
    const guard = createLeaveGuard(t, () => risk);
    guard.update();
    expect(count()).toBe(0);
    expect(unload()).toBe(false);
    risk = true;
    guard.update();
    guard.update();
    expect(count()).toBe(1);
    expect(guard.active).toBe(true);
    expect(unload()).toBe(true);
    risk = false;
    guard.update();
    expect(count()).toBe(0);
    expect(guard.active).toBe(false);
    expect(unload()).toBe(false);
  });

  it("asks again when the page is left: a tab that became read-only since never prompts", () => {
    const { t, unload } = target();
    let risk = true;
    const guard = createLeaveGuard(t, () => risk);
    guard.update();
    risk = false; // e.g. another tab chose Edit here, and nothing redrew the status yet
    expect(unload()).toBe(false);
  });
});
