// What the sync screens ask before they act on the saved files: is everything typed saved? A sync,
// a share link and the trip to GitHub's sign-in page all read the files from storage, so after a
// failed save they would carry the older text without saying so. Kept apart from the sync screens
// because the workbench (the first-visit shell) throws SaveFailed and the lazy sync chunk reads it.

/** Thrown by SyncHost.flushSaves when a file couldn't be saved; `sentence` is what the user was told. */
export class SaveFailed extends Error {
  override name = "SaveFailed";
  constructor(readonly sentence = "") {
    super(sentence || "A file couldn't be saved.");
  }
}

const PLAIN = "Your latest changes couldn't be saved on this computer.";

interface SavesHost {
  flushSaves(): Promise<void>;
  tab: { canWrite(): boolean };
}

/**
 * Finishes the pending saves. Null once everything typed is saved; else one full sentence saying
 * what wasn't (the save's own, when it has one), for the caller to stop and add what didn't happen.
 * A read-only tab never saves (storage refuses it), and each caller has its own words for that
 * tab, so there it is null.
 */
export async function unsavedProblem(host: SavesHost): Promise<string | null> {
  try {
    await host.flushSaves();
    return null;
  } catch (e) {
    if (!host.tab.canWrite()) return null;
    const sentence = e instanceof SaveFailed ? e.sentence.trim() : "";
    if (!sentence) return PLAIN;
    return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
  }
}
