import { describe, expect, it } from "vitest";
import { SaveFailed, unsavedProblem } from "./sync-saves";

const host = (flushSaves: () => Promise<void>, canWrite = true) => ({ flushSaves, tab: { canWrite: () => canWrite } });

describe("unsavedProblem (a sync, a share or a sign-in never goes ahead on text that wasn't saved)", () => {
  it("is null once everything typed is saved", async () => {
    expect(await unsavedProblem(host(async () => {}))).toBeNull();
  });

  it("gives the save's own sentence when the save failed", async () => {
    const failing = host(() => Promise.reject(new SaveFailed("main.py couldn't be saved: This browser's storage is full.")));
    expect(await unsavedProblem(failing)).toBe("main.py couldn't be saved: This browser's storage is full.");
  });

  it("ends the sentence with a full stop, so another sentence can follow it", async () => {
    const failing = host(() => Promise.reject(new SaveFailed("main.py couldn't be saved: quota exceeded")));
    expect(await unsavedProblem(failing)).toBe("main.py couldn't be saved: quota exceeded.");
  });

  it("says so in plain words when the failure has no sentence of its own", async () => {
    const plain = "Your latest changes couldn't be saved on this computer.";
    expect(await unsavedProblem(host(() => Promise.reject(new SaveFailed())))).toBe(plain);
    // An error from anywhere else is never shown as written.
    expect(await unsavedProblem(host(() => Promise.reject(new Error("IDBTransaction aborted: 0x80"))))).toBe(plain);
    expect(await unsavedProblem(host(() => Promise.reject("no")))).toBe(plain);
  });

  it("is null in a read-only tab: that tab never saves, and its own guards say why", async () => {
    expect(await unsavedProblem(host(() => Promise.reject(new SaveFailed()), false))).toBeNull();
  });
});
