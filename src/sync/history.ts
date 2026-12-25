// History (Developer profile, stage 1): the connected branch's commits, what each changed, and two
// versions of a file side by side. Read-only: nothing here writes to GitHub, moves a ref or touches
// the sync position, and nothing writes to the workspace (the snapshot is read with canWrite false).
// Stage 2's Restore reads its version here (restoreSource) and writes it in restore.ts, as an
// ordinary local edit.
//
// Every request goes through the sync client (src/sync/github.ts): the same token source, headers,
// 30 s timeout, error classes and rate-limit waits. Requests run one at a time (GitHub: "make
// requests serially"). After a rate-limit answer nothing is sent until GitHub's wait has passed
// (retryAfterMs); History never retries by itself: the person presses Try again.
//
// Costs (cold cache): opening the list 1 request (100 commits), each "Load more" 1; reopening with
// page 1 cached 1 conditional request (free when GitHub answers 304); a commit's files 1; a file's
// comparison: the commit's tree 1 and its parent's tree 1 (shared by every file of the commit; the
// parent's tree id comes with the list, else 1 more), then 1 blob per side. Compare with the last
// synced version: 0 when the file is unchanged, else the synced blob (1). Commits, trees and blobs
// never change for a sha, so once cached they cost nothing and open offline.
//
// File versions are decoded with the same rules as a sync (core/safety.ts checkBytes): binary,
// over 1 MiB, mixed line endings or hidden text-direction characters are not compared, and the
// reason is said. A size known from the tree is checked before a blob is downloaded.
import { gitBlobSha, type Eol } from "../core/bytes";
import { tryNormalizePath } from "../core/paths";
import { MAX_FILE_BYTES, checkBytes } from "../core/safety";
import type { BaseEntry, LocalFileState, WsPath } from "../core/types";
import { GitHubError, type GitHubClient } from "./github";
import { getCommitFiles, listCommits, MAX_FILE_PAGES, type CommitFile, type CommitSummary } from "./history-api";
import type { HistoryCache, TreeRow } from "./history-cache";
import { explainError, type AuthKind } from "./repo-check";

export interface HistoryDeps {
  /** The sync's client (null: this tab has no token or sign-in). */
  client: GitHubClient | null;
  remote: { owner: string; repo: string; branch: string };
  auth: AuthKind;
  cache: HistoryCache;
  online(): boolean;
  now?(): number;
  /** This computer's files, for "Compare with the last synced version" (read only). */
  local: {
    /** `remote.baseTree`: the last synced commit's tree, where the synced file's size is read. */
    snapshot(): Promise<{ local: Map<string, LocalFileState>; base: Map<string, BaseEntry>; remote?: { baseTree: string | null } | null }>;
    readText(path: string): Promise<string>;
  };
}

export type ProblemKind = "offline" | "no-token" | "rate-limit" | "gone" | "failed";

export interface Problem {
  kind: ProblemKind;
  /** One plain sentence. */
  message: string;
  /** rate-limit: when GitHub said to try again (ms since the epoch). */
  retryAt?: number;
}

export type ListResult =
  | { ok: true; commits: CommitSummary[]; next: boolean; source: "network" | "cache"; note?: Problem }
  | { ok: false; problem: Problem };

export type FilesResult = { ok: true; commit: CommitSummary; files: CommitFile[]; next: boolean; note?: Problem } | { ok: false; problem: Problem };

/** One side of a comparison. */
export type Side =
  | { kind: "text"; text: string; hidden: number }
  /** The file isn't there (added: no before; removed: no after). */
  | { kind: "absent" }
  /** It exists but can't be compared here; `reason` finishes "It can't be compared here: ...". */
  | { kind: "refused"; reason: string }
  /** It wasn't fetched (offline, rate limit, an error). */
  | { kind: "unavailable"; problem: Problem };

export interface Comparison {
  before: Side;
  after: Side;
  /** compareWithSynced only: the file is exactly as last synced (nothing was fetched). */
  same?: boolean;
}

export interface History {
  /** One page (from 1) of the branch's commits, newest first; `path` keeps the commits that changed it. */
  list(path: string | null, page: number): Promise<ListResult>;
  /** A commit's changed files (sha or a summary); `more` reads the next page of a long list. */
  files(commit: CommitSummary | string, more?: boolean): Promise<FilesResult>;
  /** The file before (first parent) and after `commit`. */
  compareInCommit(commit: CommitSummary, file: CommitFile): Promise<Comparison>;
  /** The open file as last synced against as it is on this computer now. */
  compareWithSynced(path: string): Promise<Comparison>;
  /**
   * Stage 2, Restore: the version of `file` that `commit` shows (its own version; for a file the
   * commit deleted, the version just before), with its blob id, for restore.ts. The bytes are
   * checked against that id every time, the cached copy included, and decoded with sync's rules.
   */
  restoreSource(commit: CommitSummary, file: CommitFile): Promise<SourceResult>;
}

/** A version Restore can write: exactly the bytes of blob `sha`, decoded as text. */
export interface RestoreSource {
  /** Where it goes: the file's path in that commit (never a guessed newer name). */
  path: WsPath;
  sha: string;
  /** LF text; `eol` and `bom` give back the exact bytes (encodeFileBytes). */
  text: string;
  eol: Eol;
  bom: boolean;
  /** Invisible characters it holds (kept, as a sync keeps them). */
  hidden: number;
  /** The commit whose comparison it came from. */
  commit: CommitSummary;
  /** "after": the commit's own version; "before": the version just before the commit deleted it. */
  which: "after" | "before";
}

export type SourceResult = { ok: true; source: RestoreSource } | { ok: false; side: Exclude<Side, { kind: "text" }> };

const OFFLINE: Problem = { kind: "offline", message: "This device is offline, and this part of the history isn't on this computer yet, so it needs a connection." };
const OFFLINE_CACHED: Problem = { kind: "offline", message: "This device is offline, so History shows what this computer has already seen." };
const REGULAR = new Set(["100644", "100755"]);

export function createHistory(deps: HistoryDeps): History {
  const now = () => (deps.now ?? Date.now)();
  const { cache, remote } = deps;
  let waitUntil = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const noToken = (): Problem => ({
    kind: "no-token",
    message:
      deps.auth === "app"
        ? "This tab isn't signed in to GitHub, so History shows only what this computer has seen: sign in again from the sync status."
        : "This tab has no GitHub token, so History shows only what this computer has seen: enter it again from the sync status.",
  });
  const limited = (): Problem => ({
    kind: "rate-limit",
    retryAt: waitUntil,
    message: `GitHub asked ExecFlow to wait before asking again, so History asks nothing until ${new Date(waitUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`,
  });

  /** Why GitHub can't be asked now, or null. */
  function blocked(): Problem | null {
    if (!deps.online()) return OFFLINE;
    if (!deps.client) return noToken();
    if (now() < waitUntil) return limited();
    return null;
  }

  /** Runs one request after the ones before it (serially), turning errors into a Problem. */
  function ask<T>(fn: (client: GitHubClient) => Promise<T>): Promise<T | Problem> {
    const run = queue.then(async (): Promise<T | Problem> => {
      const stop = blocked();
      if (stop) return stop;
      try {
        return await fn(deps.client!);
      } catch (e) {
        return problemOf(e);
      }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  function problemOf(e: unknown): Problem {
    if (e instanceof GitHubError) {
      if (e.kind === "rate-limit") {
        waitUntil = now() + (e.retryAfterMs ?? 60_000);
        return limited();
      }
      if (e.kind === "not-found") return { kind: "gone", message: "GitHub doesn't have this commit or branch any more (the history may have been rewritten), so it can't be shown." };
      if (e.kind === "network" && !deps.online()) return OFFLINE;
    }
    return { kind: "failed", message: explainError(e, deps.auth) };
  }

  const isProblem = (v: unknown): v is Problem => typeof v === "object" && v !== null && "kind" in v && "message" in v && !("ok" in v);

  // ---------------------------------------------------------------- trees and blobs
  async function treeRows(sha: string): Promise<{ truncated: boolean; rows: TreeRow[] } | Problem> {
    const hit = await cache.tree(sha);
    if (hit) return hit;
    const got = await ask((c) => c.getTree(sha, true));
    if (isProblem(got)) return got;
    const rows: TreeRow[] = got.entries.filter((e) => e.type !== "tree").map((e) => [e.path, e.sha, e.mode, e.size ?? -1]);
    await cache.putTree(sha, got.truncated, rows);
    return { truncated: got.truncated, rows };
  }

  async function parentTree(parent: string): Promise<string | Problem> {
    const known = await cache.commit(parent);
    if (known) return known.commit.tree;
    const got = await ask((c) => c.getCommit(parent));
    return isProblem(got) ? got : got.tree;
  }

  /**
   * A blob's bytes, checked against its id every time: a cached copy that doesn't match (the
   * database was changed under it) is asked for again, never used. Cached once they decode as text.
   */
  async function verifiedBlob(sha: string): Promise<Uint8Array | Exclude<Side, { kind: "text" }>> {
    const hit = await cache.blob(sha);
    if (hit && (await gitBlobSha(hit)) === sha) return hit;
    const got = await ask((c) => c.getBlob(sha));
    if (isProblem(got)) return { kind: "unavailable", problem: got };
    if ((await gitBlobSha(got)) !== sha) return { kind: "refused", reason: "the copy downloaded from GitHub didn't match its id" };
    if (checkBytes(got).ok) await cache.putBlob(sha, got);
    return got;
  }

  async function blobSide(sha: string): Promise<Side> {
    const bytes = await verifiedBlob(sha);
    return bytes instanceof Uint8Array ? textSide(bytes) : bytes;
  }

  function textSide(bytes: Uint8Array): Side {
    const checked = checkBytes(bytes);
    return checked.ok ? { kind: "text", text: checked.text, hidden: checked.hidden } : { kind: "refused", reason: checked.reason };
  }

  /** `path`'s entry in a tree, its type and size checked before any download; else why not. */
  async function rowIn(treeSha: string, path: string): Promise<{ sha: string } | Exclude<Side, { kind: "text" }>> {
    const tree = await treeRows(treeSha);
    if (isProblem(tree)) return { kind: "unavailable", problem: tree };
    const row = tree.rows.find((r) => r[0] === path);
    if (!row) return tree.truncated ? { kind: "refused", reason: "the repository's file list is too long for GitHub to send whole" } : { kind: "absent" };
    const [, sha, mode, size] = row;
    if (mode === "160000") return { kind: "refused", reason: "it is a submodule (a link to another repository)" };
    if (mode === "120000") return { kind: "refused", reason: "it is a symbolic link" };
    if (!REGULAR.has(mode)) return { kind: "refused", reason: "it isn't a regular file" };
    if (size > MAX_FILE_BYTES) return { kind: "refused", reason: `it is ${Math.round(size / 1024)} KB; the limit is ${MAX_FILE_BYTES / 1024} KB` };
    return { sha };
  }

  /** The version of `path` in a tree. */
  async function sideIn(treeSha: string, path: string): Promise<Side> {
    const row = await rowIn(treeSha, path);
    return "kind" in row ? row : blobSide(row.sha);
  }

  return {
    async list(path, page) {
      const cached = await cache.list(remote.branch, path, page);
      const fromCache = (note?: Problem): ListResult => ({ ok: true, commits: cached!.commits, next: cached!.next, source: "cache", ...(note ? { note } : {}) });
      const got = await ask((c) => listCommits(c, { branch: remote.branch, path, page }, cached?.etag));
      if (isProblem(got)) {
        if (!cached) return { ok: false, problem: got };
        return fromCache(got.kind === "offline" ? OFFLINE_CACHED : got);
      }
      if (got.state === "unchanged") {
        if (cached) return fromCache();
        return { ok: false, problem: { kind: "failed", message: explainError(null, deps.auth) } };
      }
      await cache.putList(remote.branch, path, page, { etag: got.page.etag, commits: got.page.commits, next: got.page.next });
      await cache.putCommits(got.page.commits);
      return { ok: true, commits: got.page.commits, next: got.page.next, source: "network" };
    },

    async files(commit, more = false) {
      const sha = typeof commit === "string" ? commit : commit.sha;
      const known = await cache.commit(sha);
      if (known?.files && !(more && known.filesNext)) return { ok: true, commit: known.commit, files: known.files, next: Boolean(known.filesNext) };
      const page = more && known?.files ? (known.filePages ?? 1) + 1 : 1;
      if (page > MAX_FILE_PAGES) return { ok: true, commit: known!.commit, files: known!.files!, next: false };
      const got = await ask((c) => getCommitFiles(c, sha, page));
      if (isProblem(got)) {
        if (known?.files) return { ok: true, commit: known.commit, files: known.files, next: Boolean(known.filesNext), note: got.kind === "offline" ? OFFLINE_CACHED : got };
        return { ok: false, problem: got };
      }
      const files = page > 1 && known?.files ? [...known.files, ...got.files] : got.files;
      await cache.putFiles(got.commit, files, got.next, page);
      return { ok: true, commit: got.commit, files, next: got.next };
    },

    async compareInCommit(commit, file) {
      if (!file.clean) {
        const refused: Side = { kind: "refused", reason: "its name isn't one a workspace can hold" };
        return { before: refused, after: refused };
      }
      const after: Side = file.status === "removed" ? { kind: "absent" } : await sideIn(commit.tree, file.path);
      let before: Side = { kind: "absent" };
      const parent = commit.parents[0];
      if (file.status !== "added" && parent) {
        const tree = await parentTree(parent);
        before = isProblem(tree) ? { kind: "unavailable", problem: tree } : await sideIn(tree, file.previousPath ?? file.path);
      }
      return { before, after };
    },

    async compareWithSynced(path) {
      const snap = await deps.local.snapshot();
      const here = snap.local.get(path);
      const base = snap.base.get(path);
      if (here?.opaque) {
        const refused: Side = { kind: "refused", reason: "this computer keeps it read-only, as it came from GitHub" };
        return { before: refused, after: refused };
      }
      const after: Side = here ? { kind: "text", text: await deps.local.readText(path), hidden: 0 } : { kind: "absent" };
      if (!base) return { before: { kind: "absent" }, after };
      if (here && here.sha === base.sha) return { before: after, after, same: true };
      if (!REGULAR.has(base.mode)) return { before: { kind: "refused", reason: "the synced version isn't a regular file" }, after };
      // The synced version's size comes from its commit's file list, read before any download: with
      // no local copy (deleted here) nothing else says whether it is over the limit.
      const tree = snap.remote?.baseTree;
      if (!tree) return { before: { kind: "refused", reason: "the synced version's size isn't known; sync once and try again" }, after };
      const row = await rowIn(tree, path);
      if ("kind" in row) return { before: row, after };
      if (row.sha !== base.sha) return { before: { kind: "refused", reason: "the synced version on GitHub doesn't match this computer's record; sync and try again" }, after };
      return { before: await blobSide(base.sha), after };
    },

    async restoreSource(commit, file) {
      const no = (side: Exclude<Side, { kind: "text" }>): SourceResult => ({ ok: false, side });
      const deleted = file.status === "removed";
      const path = file.path;
      // The name is checked again here, whatever the file list said: it becomes a workspace path.
      if (!file.clean || tryNormalizePath(path) !== path) return no({ kind: "refused", reason: "its name isn't one a workspace can hold" });
      let tree = commit.tree;
      if (deleted) {
        const parent = commit.parents[0];
        if (!parent) return no({ kind: "refused", reason: "there is no version before this commit" });
        const got = await parentTree(parent);
        if (isProblem(got)) return no({ kind: "unavailable", problem: got });
        tree = got;
      }
      const row = await rowIn(tree, path);
      if ("kind" in row) return no(row.kind === "absent" ? { kind: "refused", reason: "the commit holds no file by that name" } : row);
      const bytes = await verifiedBlob(row.sha);
      if (!(bytes instanceof Uint8Array)) return no(bytes);
      const checked = checkBytes(bytes);
      if (!checked.ok) return no({ kind: "refused", reason: checked.reason });
      return { ok: true, source: { path, sha: row.sha, text: checked.text, eol: checked.eol, bom: checked.bom, hidden: checked.hidden, commit, which: deleted ? "before" : "after" } };
    },
  };
}
