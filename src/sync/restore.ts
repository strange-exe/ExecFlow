// History stage 2, Restore: an earlier version of ONE file brought back into the workspace as an
// ordinary local edit (design: History study, section 3.5). Nothing here talks to GitHub: the
// version was read by History (history.ts restoreSource: its bytes checked against their blob id),
// and the next sync commits the restored file like anything typed, in its one commit, with the
// usual conflict copy if GitHub changed the file meanwhile. No ref is moved, nothing is forced.
//
// planRestore says what a restore would do, so the person can be asked first; applyRestore does
// it through a writer (the editor and the normal save path in the app; a MemoryStore in tests):
// - in the writer tab only, never while a sync runs (sync-gate.ts), one at a time;
// - typing not saved yet is saved first, so nothing is lost and undo has it;
// - the file must still be exactly as it was when the question was asked;
// - the text must hash to the version's blob id right before it is written;
// - a file this computer keeps read-only (binary or special, from GitHub) is never written over.
import { textBlobSha, type Eol } from "../core/bytes";
import { foldKey, tryNormalizePath } from "../core/paths";
import type { BaseEntry, LocalFileState, WsPath } from "../core/types";
import type { RestoreSource } from "./history";
import type { SyncGate } from "./sync-gate";

// Each reason finishes the sentence "<file> wasn't restored: ...".
export const RESTORE_SYNCING = "a sync is running, so nothing was changed. Restore it again once the sync has finished";
export const RESTORE_READ_ONLY = "this tab is read-only (another tab is editing this workspace), so only that tab can restore files";
export const RESTORE_CHANGED = "it changed on this computer since you were asked, so nothing was changed. Look at it, then restore it again";
export const RESTORE_UNVERIFIED = "its text didn't match the version's id on GitHub, so nothing was written";
const NOTHING = "it already is this version";

export type RestorePlan =
  /** The file already has this version (or its text, with other line endings): nothing to do. */
  | { kind: "same"; source: RestoreSource; lineEndingsOnly: boolean }
  | { kind: "refused"; source: RestoreSource; reason: string }
  /** The file is replaced. `unsynced`: it has changes the last sync didn't take to GitHub. */
  | { kind: "replace"; source: RestoreSource; localSha: string; unsynced: boolean; workflow: boolean }
  /** The file isn't here (deleted, renamed or moved since): created again at the version's path. */
  | { kind: "create"; source: RestoreSource; workflow: boolean };

export interface LocalView {
  local: ReadonlyMap<WsPath, LocalFileState>;
  base: ReadonlyMap<WsPath, BaseEntry>;
}

/** GitHub refuses changes under .github/workflows/ without the Workflows permission (engine.ts). */
const isWorkflow = (path: WsPath) => foldKey(path).startsWith(".github/workflows/");

/** What restoring `source` would do to this computer's files (`view`: a snapshot taken after saving). */
export async function planRestore(source: RestoreSource, view: LocalView, readText: (path: WsPath) => Promise<string>): Promise<RestorePlan> {
  const { path } = source;
  const refuse = (reason: string): RestorePlan => ({ kind: "refused", source, reason });
  if (tryNormalizePath(path) !== path) return refuse("its name isn't one a workspace can hold");
  const workflow = isWorkflow(path);
  const here = view.local.get(path);
  if (here) {
    if (here.opaque) return refuse("this computer keeps it read-only (it isn't a text file it can edit), so it isn't written over");
    if (here.sha === source.sha) return { kind: "same", source, lineEndingsOnly: false };
    if ((await readText(path)) === source.text) return { kind: "same", source, lineEndingsOnly: true };
    const base = view.base.get(path);
    return { kind: "replace", source, localSha: here.sha, unsynced: !base || base.sha !== here.sha, workflow };
  }
  // Not here: created again, unless another name holds its place.
  const key = foldKey(path);
  for (const other of view.local.keys()) {
    const k = foldKey(other);
    if (k === key) return refuse(`${other} is there, a name that differs only in capital letters`);
    if (k.startsWith(`${key}/`)) return refuse(`a folder with that name is in the way (it holds ${other})`);
    if (key.startsWith(`${k}/`)) return refuse(`${other} is a file, so nothing can go inside it`);
  }
  return { kind: "create", source, workflow };
}

/** How a restore reaches the workspace. */
export interface RestoreWriter {
  /** This tab holds the workspace's writer lock. */
  canWrite(): boolean;
  /** Saves typing not saved yet; rejects (with the sentence shown) when a file couldn't be saved. */
  flush(): Promise<void>;
  /** The file's blob id on this computer now, "absent", or "opaque" (kept read-only). */
  current(path: WsPath): Promise<string>;
  /** Replaces an existing file's text as ONE edit that undo takes back, saved the normal way. */
  replace(path: WsPath, text: string): Promise<void>;
  /** Creates the file (and its folders) with this text, line ending and BOM. */
  create(path: WsPath, text: string, eol: Eol, bom: boolean): Promise<void>;
}

export type RestoreOutcome = { ok: true; kind: "replaced" | "created" } | { ok: false; reason: string };

/** A clause for "<file> wasn't restored: ..." from an error (a storage limit, a failed save). */
function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim().replace(/\.$/, "") || "it couldn't be written";
}

/** Restores the plan's version. Never runs while a sync does; changes nothing unless it succeeds. */
export async function applyRestore(plan: RestorePlan, writer: RestoreWriter, gate: SyncGate): Promise<RestoreOutcome> {
  if (plan.kind === "same") return { ok: false, reason: NOTHING };
  if (plan.kind === "refused") return { ok: false, reason: plan.reason };
  if (!writer.canWrite()) return { ok: false, reason: RESTORE_READ_ONLY };
  const { source } = plan;
  const run = gate.edit(async (): Promise<RestoreOutcome> => {
    // The exact bytes of the version, checked right before they are written.
    if ((await textBlobSha(source.text, source.eol, source.bom)) !== source.sha) return { ok: false, reason: RESTORE_UNVERIFIED };
    try {
      await writer.flush();
    } catch (e) {
      return { ok: false, reason: reasonOf(e) };
    }
    if (!writer.canWrite()) return { ok: false, reason: RESTORE_READ_ONLY };
    const expected = plan.kind === "replace" ? plan.localSha : "absent";
    if ((await writer.current(source.path)) !== expected) return { ok: false, reason: RESTORE_CHANGED };
    try {
      if (plan.kind === "replace") await writer.replace(source.path, source.text);
      else await writer.create(source.path, source.text, source.eol, source.bom);
    } catch (e) {
      return { ok: false, reason: reasonOf(e) };
    }
    return { ok: true, kind: plan.kind === "replace" ? "replaced" : "created" };
  });
  return run ?? { ok: false, reason: RESTORE_SYNCING };
}
