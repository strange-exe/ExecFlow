// A sync started as the page is hidden or left (src/ui/sync-leave.ts) can be cut off at any point:
// the browser may freeze or end the page between any two requests, or after GitHub has acted on a
// request but before its answer arrives. These tests cut one sync off at every request, both ways,
// and at the final local save, then check that nothing changed on this computer and that the next
// visit's sync completes it: every change on GitHub, no conflict copy, nothing lost on either side.
import { describe, expect, it } from "vitest";
import { sync } from "./engine";
import { createClient } from "./github";
import { MemoryStore, createFakeGitHub } from "./test-helpers";

const noSleep = async () => undefined;
const now = () => new Date("2026-12-15T10:00:00");
const EXPECTED = { "a.py": "2\n", "b.py": "b\n", "r.py": "r\n" };
/** The requests of the uncut sync, in order (shas masked). */
const STEPS = [
  "GET /git/ref/heads/main",
  "GET /git/commits/<sha>",
  "GET /git/trees/<sha>?recursive=1",
  "GET /compare/<sha>...<sha>?per_page=1",
  "GET /git/blobs/<sha>",
  "GET /git/blobs/<sha>",
  "POST /git/trees",
  "GET /git/trees/<sha>?recursive=1",
  "POST /git/commits",
  "PATCH /git/refs/heads/main",
];

/** Synced once; then GitHub gets r.py, and this computer changes a.py, adds b.py, deletes c.py. */
async function scenario() {
  const gh = createFakeGitHub();
  const plain = createClient({ token: gh.token, owner: gh.owner, repo: gh.repo, fetch: gh.fetch, sleep: noSleep });
  const store = await MemoryStore.with({ "a.py": "1\n", "c.py": "c\n" });
  await sync(store, plain, { deviceName: "lab", now, branch: "main" });
  await gh.remoteCommit({ "r.py": "r\n" });
  await store.write("a.py", "2\n");
  await store.write("b.py", "b\n");
  store.delete("c.py");
  return { gh, store, plain };
}

/** A client on a page that goes away at request `at`: "before" GitHub sees it, or "after" GitHub acted on it. */
function dying(gh: ReturnType<typeof createFakeGitHub>, at: number, when: "before" | "after") {
  let n = 0;
  const state = { dead: false };
  const client = createClient({
    token: gh.token,
    owner: gh.owner,
    repo: gh.repo,
    sleep: noSleep,
    fetch: async (input, init) => {
      if (state.dead) throw new TypeError("the page went away");
      if (n++ === at) {
        state.dead = true;
        if (when === "after") await gh.fetch(input, init);
        throw new TypeError("the page went away");
      }
      return gh.fetch(input, init);
    },
  });
  return { client, state };
}

const localState = (s: MemoryStore) => JSON.stringify({ texts: s.texts(), base: [...s.base], remote: s.remote, commits: s.commits.length });

async function nextVisit(gh: ReturnType<typeof createFakeGitHub>, store: MemoryStore) {
  const client = createClient({ token: gh.token, owner: gh.owner, repo: gh.repo, fetch: gh.fetch, sleep: noSleep });
  const report = await sync(store, client, { deviceName: "lab", now, branch: "main" });
  expect(report.conflicts).toEqual([]);
  expect(gh.files()).toEqual(EXPECTED);
  expect(store.texts()).toEqual(EXPECTED);
  // And then it is done: one more sync has nothing to do.
  const again = await sync(store, client, { deviceName: "lab", now, branch: "main" });
  expect(again.commits).toBe(0);
  expect(again.pulled).toEqual([]);
}

describe("a sync cut off as the page goes away", () => {
  it("the uncut sync makes enough requests for the cuts below to cover every step", async () => {
    const { gh, store, plain } = await scenario();
    const from = gh.log.length;
    await sync(store, plain, { deviceName: "lab", now, branch: "main" });
    const steps = gh.log.slice(from).map((l) => l.replace(/[0-9a-f]{40}/g, "<sha>"));
    // Read the branch, the commit, the tree, compare, check c.py (deleted here) and download r.py,
    // write the tree, read it back, write the commit, move the branch.
    expect(steps).toEqual(STEPS);
    expect(gh.files()).toEqual(EXPECTED);
  });

  for (const when of ["before", "after"] as const) {
    it(`cut ${when} GitHub acts on any one request: nothing changes here, and the next visit completes it`, async () => {
      for (let at = 0; at < STEPS.length; at++) {
        const { gh, store } = await scenario();
        const before = localState(store);
        const headBefore = gh.head();
        const { client, state } = dying(gh, at, when);
        store.beforeCommit = () => {
          if (state.dead) throw new Error("the page went away");
        };
        await expect(sync(store, client, { deviceName: "lab", now, branch: "main" }), `cut at ${at}`).rejects.toThrow();
        expect(state.dead, `cut at ${at}`).toBe(true);
        expect(localState(store), `cut at ${at}: this computer is unchanged`).toBe(before);
        // Only a branch move that GitHub carried out shows there; the files it holds are this computer's.
        if (gh.head() !== headBefore) expect(gh.files()).toEqual(EXPECTED);
        store.beforeCommit = null;
        await nextVisit(gh, store);
      }
    });
  }

  it("cut after GitHub took everything but before this computer saved the result", async () => {
    const { gh, store, plain } = await scenario();
    const before = localState(store);
    const commits = gh.commits.size;
    store.beforeCommit = () => {
      throw new Error("the page went away");
    };
    await expect(sync(store, plain, { deviceName: "lab", now, branch: "main" })).rejects.toThrow("the page went away");
    expect(localState(store)).toBe(before);
    expect(gh.files()).toEqual(EXPECTED);
    store.beforeCommit = null;
    await nextVisit(gh, store);
    // The branch moved once only: the next visit found both sides equal and made no commit.
    expect(gh.commits.size).toBe(commits + 1);
  });
});
