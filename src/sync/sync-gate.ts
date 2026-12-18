// Keeps History's Restore (an edit made on purpose from outside the editor's typing) and a sync of
// the same workspace apart, so neither runs while the other is under way.
//
// The engine already copes with typing during a sync: its one local save is a compare-and-set, so
// a file changed meanwhile is skipped and becomes the next sync's change (engine.ts, step 7). A
// restore that landed mid-sync would be safe in that sense too, but whether it went up in this
// sync, was skipped, or was pushed over a newer version pulled a moment later would depend on the
// moment, and the person who just confirmed it couldn't tell which. So:
// - a restore asked for while a sync runs doesn't start (it changes nothing and says why);
// - a sync that falls due while a restore runs waits for it, then sees the restored file as an
//   ordinary local change.
// The sync controller wraps each sync (from its first step to its report) in `sync`, and History
// runs each restore through `edit`.

export class SyncGate {
  private running = 0;
  private editing: Promise<unknown> | null = null;

  /** True while a sync runs (or waits for a restore to finish before it starts). */
  get syncing(): boolean {
    return this.running > 0;
  }

  /** Runs one sync: after a restore under way has finished, and with restores held off until it is done. */
  async sync<T>(run: () => Promise<T>): Promise<T> {
    this.running++;
    try {
      while (this.editing) await this.editing;
      return await run();
    } finally {
      this.running--;
    }
  }

  /**
   * Runs `run` now, or returns null without running it while a sync runs or another edit does.
   * Check and claim happen in one step (no await between them), so a sync can't start in between.
   */
  edit<T>(run: () => Promise<T>): Promise<T> | null {
    if (this.running > 0 || this.editing) return null;
    const done = run();
    const claim = done.then(
      () => undefined,
      () => undefined,
    );
    this.editing = claim;
    void claim.then(() => {
      if (this.editing === claim) this.editing = null;
    });
    return done;
  }
}
