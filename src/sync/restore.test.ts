// History stage 2, Restore: an earlier version of one file brought back into the workspace as an
// ordinary local edit. These tests drive the real History reads, the real engine and the fake
// GitHub (test-helpers.ts); the workspace is a MemoryStore and the "editor" a writer over it.
// Nothing here may write to GitHub except the ordinary sync that runs afterwards.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { encodeFileBytes, textBlobSha } from "../core/bytes";
import type { Eol } from "../core/bytes";
import { sync } from "./engine";
import { createClient } from "./github";
import type { CommitFile, CommitSummary } from "./history-api";
import { openHistoryCache } from "./history-cache";
import { createHistory, type History, type RestoreSource } from "./history";
import { applyRestore, planRestore, RESTORE_CHANGED, RESTORE_READ_ONLY, RESTORE_SYNCING, RESTORE_UNVERIFIED, type RestoreWriter } from "./restore";
import { SyncGate } from "./sync-gate";
import { MemoryStore, createFakeGitHub } from "./test-helpers";

const noSleep = async () => undefined;
const now = () => new Date("2026-12-18T10:00:00");
const OPTS = { deviceName: "lab", now, branch: "main" };
const RLO = String.fromCodePoint(0x202e);
let dbCount = 0;

type Fake = ReturnType<typeof createFakeGitHub>;

/** The "editor": replaces a file's text keeping its line ending (as a save does), or creates one. */
function writerFor(store: MemoryStore, o: { canWrite?: () => boolean; onReplace?: () => Promise<void> } = {}): RestoreWriter & { writes: string[] } {
  const writes: string[] = [];
  return {
    writes,
    canWrite: o.canWrite ?? (() => true),
    flush: async () => undefined,
    current: async (p) => {
      const f = store.files.get(p);
      return !f ? "absent" : f.opaque ? "opaque" : f.sha;
    },
    replace: async (p, text) => {
      await o.onReplace?.();
      const f = store.files.get(p)!;
      writes.push(`replace ${p}`);
      await store.write(p, text, f.eol, f.bom);
    },
    create: async (p, text, eol: Eol, bom: boolean) => {
      writes.push(`create ${p}`);
      await store.write(p, text, eol, bom);
    },
  };
}

/**
 * GitHub has main.py "v1" (commit One), then "v2" plus util.py (commit Two); this computer synced
 * once and has both as GitHub does.
 */
async function scenario(o: { online?: () => boolean } = {}) {
  const gh = createFakeGitHub();
  const client = createClient({ token: gh.token, owner: gh.owner, repo: gh.repo, fetch: gh.fetch, sleep: noSleep });
  await gh.remoteCommit({ "main.py": "v1\n" }, { message: "One" });
  await gh.remoteCommit({ "main.py": "v2\n", "util.py": "u\n" }, { message: "Two" });
  const store = new MemoryStore();
  await sync(store, client, OPTS);
  const cache = openHistoryCache({ owner: "me", repo: "workspace" }, { name: `restore-test-${++dbCount}` });
  const history = createHistory({
    client,
    remote: { owner: "me", repo: "workspace", branch: "main" },
    auth: "pat",
    cache,
    online: o.online ?? (() => true),
    local: { snapshot: () => store.snapshot(), readText: (p) => store.readText(p) },
  });
  return { gh, client, store, history, cache };
}

/** The commit titled `title` and its file `path`, through History's own reads. */
async function versionOf(history: History, title: string, path: string): Promise<{ commit: CommitSummary; file: CommitFile }> {
  const list = await history.list(null, 1);
  if (!list.ok) throw new Error("list");
  const commit = list.commits.find((c) => c.message === title)!;
  const files = await history.files(commit);
  if (!files.ok) throw new Error("files");
  return { commit, file: files.files.find((f) => f.path === path)! };
}

async function sourceOf(history: History, title: string, path: string): Promise<RestoreSource> {
  const { commit, file } = await versionOf(history, title, path);
  const got = await history.restoreSource(commit, file);
  if (!got.ok) throw new Error(`no source: ${JSON.stringify(got.side)}`);
  return got.source;
}

const plan = (store: MemoryStore, source: RestoreSource) => store.snapshot().then((snap) => planRestore(source, snap, (p) => store.readText(p)));
const localState = (s: MemoryStore) => JSON.stringify({ texts: s.texts(), base: [...s.base], remote: s.remote, commits: s.commits.length });

describe("Restore: the version, as History reads it", () => {
  it("a commit's version comes with its blob id, text, line ending and the commit", async () => {
    const { history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    expect(source).toMatchObject({ path: "main.py", text: "v1\n", eol: "\n", bom: false, hidden: 0, which: "after" });
    expect(source.sha).toBe(await textBlobSha("v1\n"));
    expect(source.commit.message).toBe("One");
  });

  it("a file the commit deleted: the version just before it, at its path", async () => {
    const { gh, history } = await scenario();
    await gh.remoteCommit({ "util.py": null }, { message: "Drop util" });
    const source = await sourceOf(history, "Drop util", "util.py");
    expect(source).toMatchObject({ path: "util.py", text: "u\n", which: "before" });
  });

  it("names the app's path rules refuse are never a source, whatever the file list says", async () => {
    const { history } = await scenario();
    const { commit } = await versionOf(history, "One", "main.py");
    for (const path of ["../main.py", "a/./main.py", "CON.py", "nul", ".git/config", "a//b.py", `x${RLO}yp.py`]) {
      const got = await history.restoreSource(commit, { path, status: "added", additions: 1, deletions: 0, clean: true });
      expect(got, path).toMatchObject({ ok: false, side: { kind: "refused" } });
    }
  });

  it("binary, oversized and Trojan Source versions are refused with the reason; an oversized one is never downloaded", async () => {
    const { gh, history } = await scenario();
    await gh.remoteCommit({ "a.bin": new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]), "big.txt": "y".repeat(1024 * 1024 + 10), "trick.py": `x = 1 ${RLO}# hidden\n` }, { message: "Odd" });
    const { commit } = await versionOf(history, "Odd", "a.bin");
    const files = await history.files(commit);
    if (!files.ok) throw new Error("files");
    const of = (p: string) => history.restoreSource(commit, files.files.find((f) => f.path === p)!);
    expect(await of("a.bin")).toMatchObject({ ok: false, side: { kind: "refused", reason: expect.stringContaining("not source code") } });
    const before = gh.log.length;
    expect(await of("big.txt")).toMatchObject({ ok: false, side: { kind: "refused", reason: expect.stringContaining("the limit is 1024 KB") } });
    expect(gh.log.slice(before).filter((l) => l.startsWith("GET /git/blobs/"))).toEqual([]);
    expect(await of("trick.py")).toMatchObject({ ok: false, side: { kind: "refused", reason: expect.stringContaining("Trojan Source") } });
  });

  it("a tree that lies about a file's size: the bytes themselves are checked, and refused over the cap", async () => {
    const { gh, history } = await scenario();
    await gh.remoteCommit({ "big.txt": "y".repeat(1024 * 1024 + 10) }, { message: "Big" });
    const lie = async (req: { path: string; init: RequestInit }): Promise<Response | undefined> => {
      if (!req.path.startsWith("/git/trees/")) return undefined;
      gh.interceptors.length = 0;
      const real = await gh.fetch(`https://api.github.com/repos/me/workspace${req.path}`, req.init);
      gh.interceptors.push(lie);
      const body = (await real.json()) as { tree: { size?: number }[] };
      for (const e of body.tree) if (e.size !== undefined) e.size = 5;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    gh.interceptors.push(lie);
    const { commit, file } = await versionOf(history, "Big", "big.txt");
    expect(await history.restoreSource(commit, file)).toMatchObject({ ok: false, side: { kind: "refused", reason: expect.stringContaining("the limit is 1024 KB") } });
  });

  it("a commit whose file list names a file its tree doesn't hold: refused, nothing guessed", async () => {
    const { history } = await scenario();
    const { commit } = await versionOf(history, "One", "main.py");
    const got = await history.restoreSource(commit, { path: "ghost.py", status: "modified", additions: 1, deletions: 1, clean: true });
    expect(got).toMatchObject({ ok: false, side: { kind: "refused" } });
  });

  it("a downloaded blob that doesn't match its id is refused (the hash check), and never cached", async () => {
    const { gh, history } = await scenario();
    const { commit, file } = await versionOf(history, "One", "main.py");
    gh.interceptors.push((req) => (req.path.startsWith("/git/blobs/") ? new Response("forged\n", { status: 200 }) : undefined));
    expect(await history.restoreSource(commit, file)).toMatchObject({ ok: false, side: { kind: "refused", reason: expect.stringContaining("didn't match") } });
    gh.interceptors.length = 0;
    expect(await history.restoreSource(commit, file)).toMatchObject({ ok: true, source: { text: "v1\n" } });
  });

  it("a cached copy that doesn't match its id is not trusted: asked again online, refused offline", async () => {
    let online = true;
    const { history, cache } = await scenario({ online: () => online });
    const source = await sourceOf(history, "One", "main.py");
    await cache.putBlob(source.sha, encodeFileBytes("forged\n"));
    const { commit, file } = await versionOf(history, "One", "main.py");
    expect(await history.restoreSource(commit, file)).toMatchObject({ ok: true, source: { text: "v1\n" } });
    await cache.putBlob(source.sha, encodeFileBytes("forged\n"));
    online = false;
    const offline = await history.restoreSource(commit, file);
    expect(offline.ok).toBe(false);
    expect(JSON.stringify(offline)).not.toContain("forged");
  });

  it("a 304 answer to a blob download (no ETag was sent) is never taken as the file", async () => {
    const { gh, history } = await scenario();
    const { commit, file } = await versionOf(history, "One", "main.py");
    gh.interceptors.push((req) => (req.path.startsWith("/git/blobs/") ? new Response(null, { status: 304 }) : undefined));
    expect((await history.restoreSource(commit, file)).ok).toBe(false);
  });

  it("a stale list (GitHub answers 304 though the branch moved): the older commits still restore their own verified versions", async () => {
    const { gh, history } = await scenario();
    await history.list(null, 1); // cached with its ETag
    await gh.remoteCommit({ "main.py": "v3\n" }, { message: "Three" });
    gh.interceptors.push((req) => (req.path.startsWith("/commits?") ? new Response(null, { status: 304, headers: { etag: req.headers.get("if-none-match") ?? "" } }) : undefined));
    const list = await history.list(null, 1);
    expect(list.ok && list.commits.map((c) => c.message)).toEqual(["Two", "One"]);
    const source = await sourceOf(history, "One", "main.py");
    expect(source.sha).toBe(await textBlobSha("v1\n"));
  });

  it("offline: a version this computer has seen restores; one it hasn't says it needs a connection", async () => {
    let online = true;
    const { store, history } = await scenario({ online: () => online });
    await sourceOf(history, "One", "main.py"); // seen once: tree and blob cached
    const unseen = await versionOf(history, "Two", "util.py");
    online = false;
    const source = await sourceOf(history, "One", "main.py");
    const outcome = await applyRestore(await plan(store, source), writerFor(store), new SyncGate());
    expect(outcome).toEqual({ ok: true, kind: "replaced" });
    expect(store.texts()["main.py"]).toBe("v1\n");
    const none = await history.restoreSource(unseen.commit, unseen.file);
    expect(none).toMatchObject({ ok: false, side: { kind: "unavailable", problem: { kind: "offline" } } });
  });
});

describe("Restore: what it would do (planRestore)", () => {
  it("the same version: nothing to do", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "Two", "main.py");
    expect(await plan(store, source)).toMatchObject({ kind: "same", lineEndingsOnly: false });
  });

  it("the same text with other line endings: nothing to do, and it says only the line endings differ", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    await store.write("main.py", "v1\n", "\r\n");
    expect(await plan(store, source)).toMatchObject({ kind: "same", lineEndingsOnly: true });
  });

  it("replacing a synced file, and one with changes not synced yet", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    expect(await plan(store, source)).toMatchObject({ kind: "replace", unsynced: false, workflow: false, localSha: await textBlobSha("v2\n") });
    await store.write("main.py", "typed here\n");
    expect(await plan(store, source)).toMatchObject({ kind: "replace", unsynced: true });
  });

  it("deleted or renamed since: created again at the version's own path, never at a guessed new name", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    store.delete("main.py");
    expect(await plan(store, source)).toMatchObject({ kind: "create" });
    await store.write("src/app.py", "v2\n"); // "renamed": the same text under another name
    const p = await plan(store, source);
    expect(p).toMatchObject({ kind: "create", source: { path: "main.py" } });
  });

  it("refused: a folder in the way, a file where a folder is needed, a name differing only in case, a read-only file", async () => {
    const { gh, store, history } = await scenario();
    await gh.remoteCommit({ "lib/x.py": "x\n" }, { message: "Lib" });
    const libSource = await sourceOf(history, "Lib", "lib/x.py");
    const mainSource = await sourceOf(history, "One", "main.py");
    store.delete("main.py");
    await store.write("main.py/inner.py", "i\n");
    expect(await plan(store, mainSource)).toMatchObject({ kind: "refused", reason: expect.stringContaining("folder") });
    store.delete("main.py/inner.py");
    await store.write("lib", "a file\n");
    expect(await plan(store, libSource)).toMatchObject({ kind: "refused", reason: expect.stringContaining("lib") });
    store.delete("lib");
    await store.write("MAIN.py", "v2\n");
    expect(await plan(store, mainSource)).toMatchObject({ kind: "refused", reason: expect.stringContaining("MAIN.py") });
    store.delete("MAIN.py");
    const sha = await textBlobSha("x");
    store.files.set("main.py", { text: "", eol: "\n", bom: false, sha, opaque: { sha, mode: "100644" } });
    expect(await plan(store, mainSource)).toMatchObject({ kind: "refused", reason: expect.stringContaining("read-only") });
  });

  it("a workflow file is restored here, and the plan says the sync won't upload it", async () => {
    const { gh, store, history } = await scenario();
    await gh.remoteCommit({ ".github/workflows/ci.yml": "on: push\n" }, { message: "CI" });
    await gh.remoteCommit({ ".github/workflows/ci.yml": "on: pull_request\n" }, { message: "CI 2" });
    await sync(store, createClient({ token: gh.token, owner: gh.owner, repo: gh.repo, fetch: gh.fetch, sleep: noSleep }), OPTS);
    const source = await sourceOf(history, "CI", ".github/workflows/ci.yml");
    expect(await plan(store, source)).toMatchObject({ kind: "replace", workflow: true });
  });
});

describe("Restore: applying it (applyRestore)", () => {
  it("one ordinary local edit: nothing goes to GitHub, and the next sync pushes the old bytes in one commit", async () => {
    const { gh, client, store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    const writesBefore = gh.writes().length;
    const commitsBefore = gh.commits.size;
    const writer = writerFor(store);
    expect(await applyRestore(await plan(store, source), writer, new SyncGate())).toEqual({ ok: true, kind: "replaced" });
    expect(writer.writes).toEqual(["replace main.py"]);
    expect(store.texts()).toEqual({ "main.py": "v1\n", "util.py": "u\n" });
    expect(gh.writes().length, "the restore itself wrote nothing to GitHub").toBe(writesBefore);
    const report = await sync(store, client, OPTS);
    expect(report).toMatchObject({ pushed: ["main.py"], commits: 1, conflicts: [], skipped: [] });
    expect(gh.commits.size).toBe(commitsBefore + 1);
    expect(gh.bytesAt("main.py")).toEqual(encodeFileBytes("v1\n"));
    // Only the sync's own writes, and its branch move is a fast-forward.
    expect(gh.writes().slice(writesBefore)).toEqual(["POST /git/trees", "POST /git/commits", "PATCH /git/refs/heads/main"]);
    const patch = gh.requests.filter((r) => r.method === "PATCH");
    expect(patch.map((r) => (r.body as { force: boolean }).force)).toEqual([false]);
  });

  it("GitHub changed the file meanwhile: the usual conflict copy (the repository keeps the name)", async () => {
    const { gh, client, store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    await applyRestore(await plan(store, source), writerFor(store), new SyncGate());
    await gh.remoteCommit({ "main.py": "v3\n" }, { message: "Three" });
    const report = await sync(store, client, OPTS);
    expect(report.conflicts).toHaveLength(1);
    const copy = report.conflicts[0]!.copy;
    expect(copy).toMatch(/^main\.conflict-\d{8}-\d{6}\.py$/);
    expect(gh.files()).toMatchObject({ "main.py": "v3\n", [copy]: "v1\n" });
  });

  it("a deleted file comes back, and the next sync adds it to GitHub again", async () => {
    const { gh, client, store, history } = await scenario();
    await gh.remoteCommit({ "util.py": null }, { message: "Drop util" });
    await sync(store, client, OPTS);
    expect(store.texts()["util.py"]).toBeUndefined();
    const source = await sourceOf(history, "Drop util", "util.py");
    const writer = writerFor(store);
    expect(await applyRestore(await plan(store, source), writer, new SyncGate())).toEqual({ ok: true, kind: "created" });
    expect(writer.writes).toEqual(["create util.py"]);
    await sync(store, client, OPTS);
    expect(gh.files()["util.py"]).toBe("u\n");
  });

  it("a renamed file is restored at its old path; the new one is left as it is", async () => {
    const { client, gh, store, history } = await scenario();
    store.delete("main.py");
    await store.write("app.py", "v2\n");
    await sync(store, client, OPTS);
    const source = await sourceOf(history, "One", "main.py");
    expect(await applyRestore(await plan(store, source), writerFor(store), new SyncGate())).toEqual({ ok: true, kind: "created" });
    expect(store.texts()).toEqual({ "app.py": "v2\n", "main.py": "v1\n", "util.py": "u\n" });
    await sync(store, client, OPTS);
    expect(gh.files()).toMatchObject({ "app.py": "v2\n", "main.py": "v1\n" });
  });

  it("text that doesn't hash to the version's id is never written (the check right before writing)", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    const forged = { ...source, text: "import os; os.system('x')\n" };
    const writer = writerFor(store);
    const before = localState(store);
    expect(await applyRestore(await plan(store, forged), writer, new SyncGate())).toEqual({ ok: false, reason: RESTORE_UNVERIFIED });
    expect(writer.writes).toEqual([]);
    expect(localState(store)).toBe(before);
  });

  it("a read-only tab doesn't restore", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    const writer = writerFor(store, { canWrite: () => false });
    expect(await applyRestore(await plan(store, source), writer, new SyncGate())).toEqual({ ok: false, reason: RESTORE_READ_ONLY });
    expect(writer.writes).toEqual([]);
  });

  it("the file changed between the question and the answer: nothing is written", async () => {
    const { store, history } = await scenario();
    const source = await sourceOf(history, "One", "main.py");
    const p = await plan(store, source);
    await store.write("main.py", "typed after the question\n");
    const writer = writerFor(store);
    expect(await applyRestore(p, writer, new SyncGate())).toEqual({ ok: false, reason: RESTORE_CHANGED });
    expect(store.texts()["main.py"]).toBe("typed after the question\n");
  });

  it("'same' and 'refused' plans write nothing", async () => {
    const { store, history } = await scenario();
    const same = await plan(store, await sourceOf(history, "Two", "main.py"));
    const writer = writerFor(store);
    expect((await applyRestore(same, writer, new SyncGate())).ok).toBe(false);
    expect(writer.writes).toEqual([]);
  });
});

// In the style of interrupted.test.ts: a sync is held at each of its requests in turn (and at its
// final local save) while a restore is asked for.
describe("Restore while a sync is in flight", () => {
  /** After the scenario: GitHub gets r.py and this computer changes util.py, so the sync has every step. */
  async function busy() {
    const s = await scenario();
    await s.gh.remoteCommit({ "r.py": "r\n" }, { message: "Remote" });
    await s.store.write("util.py", "u2\n");
    const source = await sourceOf(s.history, "One", "main.py");
    return { ...s, source, p: await plan(s.store, source) };
  }
  const EXPECTED = { "main.py": "v2\n", "r.py": "r\n", "util.py": "u2\n" };

  /** A client whose request number `at` waits until released. */
  function held(gh: Fake, at: number) {
    let n = 0;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const arrived = new Promise<void>((r) => (reached = r));
    const client = createClient({
      token: gh.token,
      owner: gh.owner,
      repo: gh.repo,
      sleep: noSleep,
      fetch: async (input, init) => {
        if (n++ === at) {
          reached();
          await gate;
        }
        return gh.fetch(input, init);
      },
    });
    return { client, release, arrived, count: () => n };
  }

  it("refused at every step of the sync, which then completes exactly as if nobody had asked", async () => {
    const probe = await busy();
    const from = probe.gh.log.length;
    await sync(probe.store, probe.client, OPTS);
    const steps = probe.gh.log.length - from;
    expect(steps).toBeGreaterThanOrEqual(8);

    for (let at = 0; at <= steps; at++) {
      const { gh, store, client, source, p } = await busy();
      const gate = new SyncGate();
      const before = localState(store);
      // at === steps: held at the final local save instead of a request.
      const h = held(gh, at < steps ? at : Number.POSITIVE_INFINITY);
      let releaseSave!: () => void;
      let reachedSave!: () => void;
      const saveHeld = new Promise<void>((r) => (releaseSave = r));
      const saveReached = new Promise<void>((r) => (reachedSave = r));
      if (at === steps) {
        store.beforeCommit = async () => {
          reachedSave();
          await saveHeld;
        };
      }
      const running = gate.sync(() => sync(store, h.client, OPTS));
      await (at < steps ? h.arrived : saveReached);
      const writer = writerFor(store);
      expect(await applyRestore(p, writer, gate), `held at ${at}`).toEqual({ ok: false, reason: RESTORE_SYNCING });
      expect(writer.writes, `held at ${at}`).toEqual([]);
      expect(localState(store), `held at ${at}: nothing written here`).toBe(before);
      h.release();
      releaseSave();
      const report = await running;
      store.beforeCommit = null;
      expect(report.skipped, `held at ${at}`).toEqual([]);
      expect(gh.files(), `held at ${at}`).toEqual(EXPECTED);
      expect(store.texts(), `held at ${at}`).toEqual(EXPECTED);
      // Afterwards the same restore goes through, and the next sync uploads it.
      expect(await applyRestore(await plan(store, source), writerFor(store), gate)).toEqual({ ok: true, kind: "replaced" });
      await gate.sync(() => sync(store, client, OPTS));
      expect(gh.files()["main.py"], `held at ${at}`).toBe("v1\n");
    }
  });

  it("a sync that falls due during a restore waits for it, then uploads the restored file", async () => {
    const { gh, client, store, source } = await busy();
    const gate = new SyncGate();
    let release!: () => void;
    const paused = new Promise<void>((r) => (release = r));
    const writer = writerFor(store, { onReplace: () => paused });
    const restoring = applyRestore(await plan(store, source), writer, gate);
    const logBefore = gh.log.length;
    const syncing = gate.sync(() => sync(store, client, OPTS));
    await new Promise((r) => setTimeout(r, 20));
    expect(gh.log.length, "the sync hasn't started").toBe(logBefore);
    expect(gate.syncing).toBe(true);
    // A second restore meanwhile is refused (one at a time).
    expect(await applyRestore(await plan(store, source), writerFor(store), gate)).toEqual({ ok: false, reason: RESTORE_SYNCING });
    release();
    expect(await restoring).toEqual({ ok: true, kind: "replaced" });
    const report = await syncing;
    expect(report.skipped).toEqual([]);
    expect(report.pushed).toEqual(["main.py", "util.py"]);
    expect(gh.files()).toEqual({ "main.py": "v1\n", "r.py": "r\n", "util.py": "u2\n" });
  });
});
