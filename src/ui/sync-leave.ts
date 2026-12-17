// Leaving with work GitHub doesn't have (students on shared lab computers go on elsewhere).
//
// - When the page is hidden or left (visibilitychange to hidden, pagehide), a sync starts at once
//   (SyncScheduler.leaving). Hidden is the last state a page can count on seeing; after it the page
//   may be frozen or ended with no further event, so this sync may not finish. It is safe to cut
//   off: nothing is written here before its final save, and the next visit completes it
//   (src/sync/interrupted.test.ts).
// - The browser's own "Leave site?" prompt shows on close or reload only when the changes can't
//   leave by themselves: a sync failed, is waiting, offline, needs a token or a choice, is still
//   running, or automatic sync is off. The beforeunload listener exists only while that holds, so
//   the rest of the time the page stays eligible for the back/forward cache.
//   https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event
//   https://developer.chrome.com/docs/web-platform/page-lifecycle-api
// What counts is the top bar's sync status (its phase and unsynced count): one source of truth.
import type { SyncPhase } from "./sync-status";

export interface LeaveState {
  /** The workspace is connected to a repository. */
  connected: boolean;
  /** This tab edits the workspace (a read-only tab neither syncs nor warns). */
  writer: boolean;
  /** Files changed, added or deleted here that GitHub doesn't have (the status's count). */
  unsynced: number;
  /** The phase the status shows. */
  phase: SyncPhase;
  autoSync: boolean;
}

/** Phases in which the unsynced changes can't reach GitHub by themselves on the way out. */
const STUCK: ReadonlySet<SyncPhase> = new Set<SyncPhase>(["failed", "waiting", "offline", "needs-token", "needs-choice", "syncing"]);

/** Worth a sync as the page is hidden or left (the scheduler adds its own conditions). */
export function syncOnLeave(s: LeaveState): boolean {
  return s.connected && s.writer && s.unsynced > 0 && s.phase !== "needs-token" && s.phase !== "not-connected";
}

/** The browser's leave prompt is shown. */
export function warnOnLeave(s: LeaveState): boolean {
  if (!s.connected || !s.writer || s.unsynced <= 0) return false;
  return !s.autoSync || STUCK.has(s.phase);
}

export interface LeaveGuard {
  /** Adds or removes the listener to match the condition now. */
  update(): void;
  readonly active: boolean;
}

/**
 * Keeps one beforeunload listener on `target` while `atRisk()` holds. The listener asks again as
 * the page is left, so a tab that turned read-only before the next update never prompts.
 */
export function createLeaveGuard(target: Pick<EventTarget, "addEventListener" | "removeEventListener">, atRisk: () => boolean): LeaveGuard {
  let active = false;
  const onBeforeUnload = (e: Event) => {
    if (!atRisk()) return;
    // The current way, plus returnValue for older engines (MDN, beforeunload_event).
    e.preventDefault();
    (e as BeforeUnloadEvent).returnValue = true;
  };
  return {
    update() {
      const want = atRisk();
      if (want === active) return;
      active = want;
      if (want) target.addEventListener("beforeunload", onBeforeUnload);
      else target.removeEventListener("beforeunload", onBeforeUnload);
    },
    get active() {
      return active;
    },
  };
}
