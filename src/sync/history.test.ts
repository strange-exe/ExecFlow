import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { textBlobSha } from "../core/bytes";
import type { BaseEntry, LocalFileState } from "../core/types";
import { createClient, hasNextLink } from "./github";
import { commitFilesPath, getCommitFiles, listCommits, listCommitsPath, MAX_MESSAGE, readCommit, readFile } from "./history-api";
import { deleteHistoryDb, openHistoryCache } from "./history-cache";
import { createHistory, type HistoryDeps } from "./history";
import { TEST_TOKEN, createFakeGitHub } from "./test-helpers";

const SHA = "a".repeat(40);
const RLO = String.fromCodePoint(0x202e);
let dbCount = 0;
const dbName = () => `history-test-${++dbCount}`;

function setUp(o: { online?: boolean; client?: boolean; local?: Map<string, LocalFileState>; base?: Map<string, BaseEntry>; baseTree?: string | null; texts?: Record<string, string>; now?: () => number; fake?: ReturnType<typeof createFakeGitHub> } = {}) {
  const fake = o.fake ?? createFakeGitHub();
  const client = createClient({ token: TEST_TOKEN, owner: "me", repo: "workspace", fetch: fake.fetch, sleep: async () => undefined });
  const name = dbName();
  let online = o.online ?? true;
  const deps: HistoryDeps = {
    client: o.client === false ? null : client,
    remote: { owner: "me", repo: "workspace", branch: "main" },
    auth: "pat",
    cache: openHistoryCache({ owner: "me", repo: "workspace" }, { name }),
    online: () => online,
    now: o.now,
    local: {
      snapshot: async () => ({ local: o.local ?? new Map(), base: o.base ?? new Map(), remote: o.baseTree === undefined ? null : { baseTree: o.baseTree } }),
      readText: async (p) => o.texts?.[p] ?? "",
    },
  };
  return { fake, client, deps, name, setOnline: (v: boolean) => (online = v), gets: () => fake.log.filter((l) => l.startsWith("GET")) };
}

/** A fake commit's tree id, read without a request. */
const treeOf = async (fake: ReturnType<typeof createFakeGitHub>, commit: string) => fake.commits.get(commit)!.tree;

async function commitsOf(fake: ReturnType<typeof createFakeGitHub>, n: number) {
  for (let i = 1; i <= n; i++) await fake.remoteCommit({ "main.py": `print(${i})\n` }, { message: `Change ${i}` });
}

describe("History's GitHub reads (history-api)", () => {
  it("builds List commits queries with URLSearchParams, so a file name can't change the path", () => {
    expect(listCommitsPath("main", null, 1)).toBe("/commits?sha=main&per_page=100&page=1");
    expect(listCommitsPath("feat/x", "../../user & me?.py", 2)).toBe("/commits?sha=feat%2Fx&path=..%2F..%2Fuser+%26+me%3F.py&per_page=100&page=2");
    expect(() => listCommitsPath("main", null, 0)).toThrow();
    expect(commitFilesPath(SHA, 1)).toBe(`/commits/${SHA}?per_page=300&page=1`);
    expect(() => commitFilesPath("HEAD", 1)).toThrow();
    expect(() => commitFilesPath(SHA, 11)).toThrow();
  });

  it("readCommits refuses any path but /commits before anything is sent", async () => {
    const { client, fake } = setUp();
    for (const bad of ["/git/refs/heads/main", "/commits/../../user", "/commits?x=<a>", "https://evil.example/commits", "/commits/abc"]) {
      await expect(client.readCommits("listCommits", bad)).rejects.toThrow(TypeError);
    }
    expect(fake.log).toEqual([]);
  });

  it("reads a Link header's rel=next only, in any order and case", () => {
    expect(hasNextLink('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=9>; rel="last"')).toBe(true);
    expect(hasNextLink('<https://a/x?page=1>; rel="prev", <https://a/x?page=1>; rel="first"')).toBe(false);
    expect(hasNextLink("<https://a/x>; REL=next")).toBe(true);
    expect(hasNextLink('<https://a/x>; rel="prev next"')).toBe(true);
    expect(hasNextLink('<https://a/next>; rel="nextpage"')).toBe(false);
    expect(hasNextLink(null)).toBe(false);
  });

  it("keeps hostile commit fields as capped plain text and refuses malformed ones", () => {
    const item = (o: Record<string, unknown> = {}) => ({ sha: SHA, parents: [{ sha: SHA }], commit: { message: "m", tree: { sha: SHA }, author: { name: "A", date: "2026-01-02T03:04:05Z" } }, ...o });
    const hostile = readCommit(item({ commit: { message: `<img src=x onerror=alert(1)>${RLO}` + "x".repeat(10_000), tree: { sha: SHA }, author: { name: `${RLO}<b>`.repeat(300), date: "not a date" } } }))!;
    expect(hostile.message.startsWith(`<img src=x onerror=alert(1)>${RLO}`)).toBe(true);
    expect(hostile.message.length).toBe(MAX_MESSAGE);
    expect(hostile.author.length).toBe(200);
    expect(hostile.date).toBeNull();
    expect(readCommit(item())!.date).toBe("2026-01-02T03:04:05.000Z");
    expect(readCommit(item({ sha: "HEAD" }))).toBeNull();
    expect(readCommit(item({ parents: [{ sha: "x" }] }))).toBeNull();
    expect(readCommit(item({ commit: { message: 5, tree: { sha: SHA } } }))).toBeNull();
    expect(readCommit(item({ commit: { message: "m", tree: { sha: SHA }, author: null } }))!.author).toBe("");
  });

  it("files: unknown status is 'changed', and names a workspace can't hold are listed but marked", () => {
    expect(readFile({ filename: "a.py", status: "exploded", additions: -1, deletions: 2.5 })).toEqual({ path: "a.py", status: "changed", additions: 0, deletions: 0, clean: true });
    expect(readFile({ filename: "../etc/passwd", status: "added" })!.clean).toBe(false);
    expect(readFile({ filename: "b.py", status: "renamed", previous_filename: "x/../y" })).toMatchObject({ previousPath: "x/../y", clean: false });
    expect(readFile({ filename: "", status: "added" })).toBeNull();
    expect(readFile({ filename: 7 })).toBeNull();
  });

  it("pages 200 commits by number: 100, then 100 with no next, and never follows the Link URL", async () => {
    const { fake, client } = setUp();
    await commitsOf(fake, 200);
    const one = await listCommits(client, { branch: "main", path: null, page: 1 });
    const two = await listCommits(client, { branch: "main", path: null, page: 2 });
    if (one.state !== "ok" || two.state !== "ok") throw new Error("expected pages");
    expect(one.page.commits).toHaveLength(100);
    expect(one.page.commits[0]!.message).toBe("Change 200");
    expect(one.page.next).toBe(true);
    expect(two.page.commits.at(-1)!.message).toBe("Change 1");
    expect(two.page.next).toBe(false);
    // The fake's Link points at /repositories/1/...: nothing ever went there.
    expect(fake.log).toEqual(["GET /commits?sha=main&per_page=100&page=1", "GET /commits?sha=main&per_page=100&page=2"]);
  });

  it("a commit's files come from Get a commit; its patch text is never kept", async () => {
    const { fake, client } = setUp();
    await fake.remoteCommit({ "a.py": "1\n", "b.py": "x\n" });
    const sha = await fake.remoteCommit({ "a.py": "2\n", "b.py": null, "c.py": "new\n" }, { message: "Edit" });
    const page = await getCommitFiles(client, sha, 1);
    expect(page.commit.message).toBe("Edit");
    expect(page.files).toEqual([
      { path: "a.py", status: "modified", additions: 1, deletions: 1, clean: true },
      { path: "b.py", status: "removed", additions: 0, deletions: 1, clean: true },
      { path: "c.py", status: "added", additions: 1, deletions: 0, clean: true },
    ]);
    expect(JSON.stringify(page)).not.toContain("patch");
  });
});

describe("History (history.ts)", () => {
  it("opening History for a 200-commit repository costs one request, Load more one more", async () => {
    const { fake, deps, gets } = setUp();
    await commitsOf(fake, 200);
    const h = createHistory(deps);
    const first = await h.list(null, 1);
    expect(first).toMatchObject({ ok: true, source: "network", next: true });
    expect(gets()).toEqual(["GET /commits?sha=main&per_page=100&page=1"]);
    const more = await h.list(null, 2);
    expect(more).toMatchObject({ ok: true, next: false });
    expect(gets()).toHaveLength(2);
  });

  it("opened again with page 1 cached: one conditional request, a 304, and the cached list", async () => {
    const { fake, deps } = setUp();
    await commitsOf(fake, 3);
    await createHistory(deps).list(null, 1);
    const again = await createHistory(deps).list(null, 1);
    expect(again).toMatchObject({ ok: true, source: "cache" });
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[1]!.headers.get("if-none-match")).toMatch(/^W\//);
    // The branch moved: the same one request brings the new list.
    await fake.remoteCommit({ "x.py": "1\n" }, { message: "Newer" });
    const moved = await createHistory(deps).list(null, 1);
    expect(moved.ok && moved.commits[0]!.message).toBe("Newer");
    expect(fake.requests).toHaveLength(3);
  });

  it("filters to one file's commits with path=", async () => {
    const { fake, deps, gets } = setUp();
    await fake.remoteCommit({ "a.py": "1\n" }, { message: "A1" });
    await fake.remoteCommit({ "b.py": "1\n" }, { message: "B1" });
    await fake.remoteCommit({ "a.py": "2\n" }, { message: "A2" });
    const r = await createHistory(deps).list("a.py", 1);
    expect(r.ok && r.commits.map((c) => c.message)).toEqual(["A2", "A1"]);
    expect(gets()).toEqual(["GET /commits?sha=main&path=a.py&per_page=100&page=1"]);
  });

  it("offline: the cached list opens without a request; nothing cached says it needs a connection", async () => {
    const { fake, deps, setOnline } = setUp();
    await commitsOf(fake, 2);
    await createHistory(deps).list(null, 1);
    setOnline(false);
    const cached = await createHistory(deps).list(null, 1);
    expect(cached).toMatchObject({ ok: true, source: "cache", note: { kind: "offline" } });
    const none = await createHistory(deps).list("other.py", 1);
    expect(none).toMatchObject({ ok: false, problem: { kind: "offline" } });
    expect(fake.requests).toHaveLength(1);
  });

  it("a rate limit says when to try again and sends nothing before then (no retry loop)", async () => {
    let t = 1_000_000;
    const { fake, deps } = setUp({ now: () => t });
    await commitsOf(fake, 1);
    fake.interceptors.push(() => new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403, headers: { "x-ratelimit-remaining": "0", "retry-after": "120" } }));
    const h = createHistory(deps);
    const r = await h.list(null, 1);
    expect(r).toMatchObject({ ok: false, problem: { kind: "rate-limit", retryAt: t + 120_000 } });
    t += 60_000;
    const early = await h.list(null, 1);
    expect(early).toMatchObject({ ok: false, problem: { kind: "rate-limit", retryAt: 1_000_000 + 120_000 } });
    expect(fake.requests).toHaveLength(1);
    fake.interceptors.length = 0;
    t += 61_000;
    expect(await h.list(null, 1)).toMatchObject({ ok: true });
    expect(fake.requests).toHaveLength(2);
  });

  it("without a token in this tab: cached history only, and it says why", async () => {
    const { deps } = setUp({ client: false });
    expect(await createHistory(deps).list(null, 1)).toMatchObject({ ok: false, problem: { kind: "no-token" } });
  });

  it("the cache is keyed by owner/repo: another repository sees none of it", async () => {
    const { fake, deps, name } = setUp();
    await commitsOf(fake, 1);
    await createHistory(deps).list(null, 1);
    const other = openHistoryCache({ owner: "someone", repo: "else" }, { name });
    expect(await other.list("main", null, 1)).toBeNull();
    expect(await openHistoryCache({ owner: "ME", repo: "Workspace" }, { name }).list("main", null, 1)).not.toBeNull();
  });

  it("compares a modified file from blobs (both trees once, then cached), and an added one against nothing", async () => {
    const { fake, deps, gets } = setUp();
    await fake.remoteCommit({ "a.py": "one\ntwo\n" }, { message: "first" });
    await fake.remoteCommit({ "a.py": "one\nTWO\n", "n.py": "new\n" }, { message: "second" });
    const h = createHistory(deps);
    const list = await h.list(null, 1);
    if (!list.ok) throw new Error("list");
    const files = await h.files(list.commits[0]!);
    if (!files.ok) throw new Error("files");
    const modified = files.files.find((f) => f.path === "a.py")!;
    const cmp = await h.compareInCommit(list.commits[0]!, modified);
    expect(cmp).toMatchObject({ before: { kind: "text", text: "one\ntwo\n" }, after: { kind: "text", text: "one\nTWO\n" } });
    // list 1 + files 1 + commit tree 1 + parent tree 1 (its tree sha came with the list) + 2 blobs
    expect(gets()).toHaveLength(6);
    const added = await h.compareInCommit(list.commits[0]!, files.files.find((f) => f.path === "n.py")!);
    expect(added).toMatchObject({ before: { kind: "absent" }, after: { kind: "text", text: "new\n" } });
    expect(gets()).toHaveLength(7);
    // Again: everything from the cache.
    await h.compareInCommit(list.commits[0]!, modified);
    expect(gets()).toHaveLength(7);
  });

  it("binary and oversized versions are not compared and say why; an oversized blob is never downloaded", async () => {
    const { fake, deps, gets } = setUp();
    await fake.remoteCommit({ "a.bin": "x\n", "big.txt": "small\n" });
    const sha = await fake.remoteCommit({ "a.bin": new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]), "big.txt": "y".repeat(1024 * 1024 + 10) });
    const h = createHistory(deps);
    const files = await h.files(sha);
    if (!files.ok) throw new Error("files");
    const bin = await h.compareInCommit(files.commit, files.files.find((f) => f.path === "a.bin")!);
    expect(bin).toMatchObject({ after: { kind: "refused", reason: expect.stringContaining("not source code") } });
    const before = gets().length;
    const big = await h.compareInCommit(files.commit, files.files.find((f) => f.path === "big.txt")!);
    expect(big).toMatchObject({ after: { kind: "refused", reason: expect.stringContaining("the limit is 1024 KB") } });
    const blobGets = gets().slice(before).filter((l) => l.startsWith("GET /git/blobs/"));
    // Only the small old version was downloaded.
    expect(blobGets).toHaveLength(1);
  });

  it("a blob whose bytes don't match its id is refused and not cached", async () => {
    const { fake, deps } = setUp();
    const sha = await fake.remoteCommit({ "a.py": "real\n" });
    fake.interceptors.push((req) => (req.path.startsWith("/git/blobs/") ? new Response("forged\n", { status: 200 }) : undefined));
    const h = createHistory(deps);
    const files = await h.files(sha);
    if (!files.ok) throw new Error("files");
    const r = await h.compareInCommit(files.commit, files.files[0]!);
    expect(r).toMatchObject({ after: { kind: "refused", reason: expect.stringContaining("didn't match") } });
    fake.interceptors.length = 0;
    expect(await h.compareInCommit(files.commit, files.files[0]!)).toMatchObject({ after: { kind: "text", text: "real\n" } });
  });

  it("a name a workspace can't hold is never compared", async () => {
    const { deps } = setUp();
    const h = createHistory(deps);
    const r = await h.compareInCommit({ sha: SHA, tree: SHA, parents: [], message: "", author: "", date: null }, { path: "../x", status: "added", additions: 0, deletions: 0, clean: false });
    expect(r).toMatchObject({ before: { kind: "refused" }, after: { kind: "refused" } });
  });

  it("compare with the last synced version: 0 requests when unchanged, 1 blob when changed, then 0", async () => {
    const synced = "print(1)\n";
    const baseSha = await textBlobSha(synced);
    const local = new Map<string, LocalFileState>([["main.py", { path: "main.py", sha: baseSha, eol: "\n", bom: false }]]);
    const same = setUp({ local, base: new Map([["main.py", { path: "main.py", sha: baseSha, mode: "100644" }]]), texts: { "main.py": synced } });
    await same.fake.remoteCommit({ "main.py": synced });
    expect(await createHistory(same.deps).compareWithSynced("main.py")).toMatchObject({ same: true, after: { kind: "text", text: synced } });
    expect(same.fake.requests).toHaveLength(0);

    const edited = "print(2)\n";
    const changedFake = createFakeGitHub();
    const changedTree = await treeOf(changedFake, await changedFake.remoteCommit({ "main.py": synced }));
    const changed = setUp({
      fake: changedFake,
      local: new Map([["main.py", { path: "main.py", sha: await textBlobSha(edited), eol: "\n", bom: false }]]),
      base: new Map([["main.py", { path: "main.py", sha: baseSha, mode: "100644" }]]),
      baseTree: changedTree,
      texts: { "main.py": edited },
    });
    const h = createHistory(changed.deps);
    expect(await h.compareWithSynced("main.py")).toMatchObject({ before: { kind: "text", text: synced }, after: { kind: "text", text: edited } });
    // The synced commit's file list first (for the file's size), then the blob.
    expect(changed.gets()).toEqual([`GET /git/trees/${changedTree}?recursive=1`, `GET /git/blobs/${baseSha}`]);
    await h.compareWithSynced("main.py");
    expect(changed.gets()).toHaveLength(2);
    // A file never synced has no earlier version.
    const fresh = setUp({ local: new Map([["new.py", { path: "new.py", sha: baseSha, eol: "\n", bom: false }]]), texts: { "new.py": synced } });
    expect(await createHistory(fresh.deps).compareWithSynced("new.py")).toMatchObject({ before: { kind: "absent" } });
  });

  it("compare with the last synced version checks the synced file's size before any download", async () => {
    // Deleted on this computer, so there is no read-only local copy to say it was too large.
    const big = "x".repeat(2 * 1024 * 1024);
    const fake = createFakeGitHub();
    const tree = await treeOf(fake, await fake.remoteCommit({ "data.txt": big }));
    const bigSha = await textBlobSha(big);
    const s = setUp({ fake, base: new Map([["data.txt", { path: "data.txt", sha: bigSha, mode: "100644" }]]), baseTree: tree });
    const r = await createHistory(s.deps).compareWithSynced("data.txt");
    expect(r.before).toEqual({ kind: "refused", reason: "it is 2048 KB; the limit is 1024 KB" });
    expect(r.after).toEqual({ kind: "absent" });
    expect(s.gets().some((g) => g.startsWith("GET /git/blobs/"))).toBe(false);
    // No synced tree known (a workspace from before it was kept): refused, not downloaded blind.
    const blind = setUp({ fake, base: new Map([["data.txt", { path: "data.txt", sha: bigSha, mode: "100644" }]]), baseTree: null });
    expect((await createHistory(blind.deps).compareWithSynced("data.txt")).before).toMatchObject({ kind: "refused" });
    expect(blind.gets().some((g) => g.startsWith("GET /git/blobs/"))).toBe(false);
  });

  it("deleteHistoryDb empties the cache (Disconnect, Sign out and clear)", async () => {
    const { fake, deps, name } = setUp();
    await commitsOf(fake, 1);
    await createHistory(deps).list(null, 1);
    deps.cache.close();
    await deleteHistoryDb(name);
    expect(await openHistoryCache({ owner: "me", repo: "workspace" }, { name }).list("main", null, 1)).toBeNull();
  });

  it("blobs stay under their size cap, the least recently used dropped first", async () => {
    let t = 0;
    const cache = openHistoryCache({ owner: "me", repo: "workspace" }, { name: dbName(), blobCap: 25, now: () => ++t });
    const ten = (n: number) => new Uint8Array(10).fill(n);
    await cache.putBlob("1".repeat(40), ten(1));
    await cache.putBlob("2".repeat(40), ten(2));
    await cache.blob("1".repeat(40)); // used again: 2 is now the oldest
    await cache.putBlob("3".repeat(40), ten(3));
    expect(await cache.blob("2".repeat(40))).toBeNull();
    expect(await cache.blob("1".repeat(40))).not.toBeNull();
    expect(await cache.blob("3".repeat(40))).not.toBeNull();
  });
});
