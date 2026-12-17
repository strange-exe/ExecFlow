// History's cache (Developer profile): what GitHub said about commits, trees and file versions,
// kept in a database of its own, "codeeditor-history" (not the workspace database: no schema
// change there, and it can be dropped whole). Commits, trees and blobs never change for a given
// sha, so they are kept as they are; a commit list is kept with its ETag and asked again
// conditionally. Every key starts with owner/repo, so two connections never mix.
//
// Sizes are capped: blobs (only text files of 1 MiB or less are ever stored) at BLOB_CAP_BYTES in
// all, dropped by last use; lists, commits and trees by count, oldest stored first. Disconnect and
// "Sign out and clear this computer" delete the whole database (deleteHistoryDb). It holds no token
// and no response headers. If IndexedDB can't be used (a private window, storage full), History
// just works without a cache: every read here answers "not cached", every write is skipped.
import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { CommitFile, CommitSummary } from "./history-api";

export const HISTORY_DB = "codeeditor-history";
export const BLOB_CAP_BYTES = 20 * 1024 * 1024;
export const LIST_CAP = 200;
export const COMMIT_CAP = 3000;
export const TREE_CAP = 100;

/** [path, blob sha, mode, size or -1] */
export type TreeRow = [string, string, string, number];

export interface ListRecord {
  key: string;
  etag: string | null;
  commits: CommitSummary[];
  next: boolean;
  used: number;
}

export interface CommitRecord {
  key: string;
  commit: CommitSummary;
  /** The commit's files once fetched (all pages read so far), and whether GitHub has more. */
  files?: CommitFile[];
  filesNext?: boolean;
  filePages?: number;
  used: number;
}

interface TreeRecord {
  key: string;
  truncated: boolean;
  rows: TreeRow[];
  used: number;
}

interface HistorySchema extends DBSchema {
  lists: { key: string; value: ListRecord; indexes: { used: number } };
  commits: { key: string; value: CommitRecord; indexes: { used: number } };
  trees: { key: string; value: TreeRecord; indexes: { used: number } };
  blobs: { key: string; value: { key: string; bytes: Uint8Array } };
  blobmeta: { key: string; value: { key: string; size: number; used: number }; indexes: { used: number } };
}

type Db = IDBPDatabase<HistorySchema>;

export interface HistoryCache {
  list(branch: string, path: string | null, page: number): Promise<ListRecord | null>;
  putList(branch: string, path: string | null, page: number, value: { etag: string | null; commits: CommitSummary[]; next: boolean }): Promise<void>;
  commit(sha: string): Promise<CommitRecord | null>;
  /** Keeps commit summaries (from a list): files already stored for one are kept. */
  putCommits(commits: readonly CommitSummary[]): Promise<void>;
  putFiles(commit: CommitSummary, files: CommitFile[], next: boolean, pages: number): Promise<void>;
  tree(sha: string): Promise<{ truncated: boolean; rows: TreeRow[] } | null>;
  putTree(sha: string, truncated: boolean, rows: TreeRow[]): Promise<void>;
  blob(sha: string): Promise<Uint8Array | null>;
  putBlob(sha: string, bytes: Uint8Array): Promise<void>;
  close(): void;
}

export interface CacheOptions {
  name?: string;
  now?: () => number;
  blobCap?: number;
  listCap?: number;
  commitCap?: number;
  treeCap?: number;
}

export function openHistoryCache(where: { owner: string; repo: string }, options: CacheOptions = {}): HistoryCache {
  const name = options.name ?? HISTORY_DB;
  const now = options.now ?? Date.now;
  const repoKey = `${where.owner.toLowerCase()}/${where.repo.toLowerCase()}`;
  const k = (...parts: (string | number)[]) => [repoKey, ...parts].join("|");
  let closed = false;
  let opening: Promise<Db | null> | null = null;

  function db(): Promise<Db | null> {
    if (closed) return Promise.resolve(null);
    opening ??= openDB<HistorySchema>(name, 1, {
      upgrade(d) {
        for (const store of ["lists", "commits", "trees", "blobmeta"] as const) d.createObjectStore(store, { keyPath: "key" }).createIndex("used", "used");
        d.createObjectStore("blobs", { keyPath: "key" });
      },
      // Another tab is deleting the database (Disconnect, "Sign out and clear"): let it, for good.
      blocking() {
        closed = true;
        void opening?.then((d) => d?.close());
      },
    }).catch(() => null);
    return opening;
  }

  /** Runs `fn` with the database; any failure counts as "not cached". */
  async function use<T>(fallback: T, fn: (d: Db) => Promise<T>): Promise<T> {
    try {
      const d = await db();
      return d && !closed ? await fn(d) : fallback;
    } catch {
      return fallback;
    }
  }

  /** Drops the oldest records of `store` past `cap`. */
  async function trim(d: Db, store: "lists" | "commits" | "trees", cap: number) {
    const tx = d.transaction(store, "readwrite");
    let extra = (await tx.store.count()) - cap;
    if (extra > 0) {
      let cursor = await tx.store.index("used").openCursor();
      while (cursor && extra-- > 0) {
        await cursor.delete();
        cursor = await cursor.continue();
      }
    }
    await tx.done;
  }

  return {
    list: (branch, path, page) => use(null, async (d) => (await d.get("lists", k("list", branch, path ?? "", page))) ?? null),
    putList: (branch, path, page, value) =>
      use(undefined, async (d) => {
        await d.put("lists", { key: k("list", branch, path ?? "", page), ...value, used: now() });
        await trim(d, "lists", options.listCap ?? LIST_CAP);
      }),
    commit: (sha) => use(null, async (d) => (await d.get("commits", k(sha))) ?? null),
    putCommits: (list) =>
      use(undefined, async (d) => {
        const tx = d.transaction("commits", "readwrite");
        const t = now();
        await Promise.all(
          list.map(async (commit) => {
            const old = await tx.store.get(k(commit.sha));
            await tx.store.put({ ...old, key: k(commit.sha), commit, used: t });
          }),
        );
        await tx.done;
        await trim(d, "commits", options.commitCap ?? COMMIT_CAP);
      }),
    putFiles: (commit, files, next, pages) =>
      use(undefined, async (d) => {
        await d.put("commits", { key: k(commit.sha), commit, files, filesNext: next, filePages: pages, used: now() });
        await trim(d, "commits", options.commitCap ?? COMMIT_CAP);
      }),
    tree: (sha) =>
      use(null, async (d) => {
        const r = await d.get("trees", k("tree", sha));
        return r ? { truncated: r.truncated, rows: r.rows } : null;
      }),
    putTree: (sha, truncated, rows) =>
      use(undefined, async (d) => {
        await d.put("trees", { key: k("tree", sha), truncated, rows, used: now() });
        await trim(d, "trees", options.treeCap ?? TREE_CAP);
      }),
    blob: (sha) =>
      use(null, async (d) => {
        const r = await d.get("blobs", k("blob", sha));
        if (!r) return null;
        // Last use, for the size cap's eviction order.
        await d.put("blobmeta", { key: k("blob", sha), size: r.bytes.byteLength, used: now() });
        return r.bytes;
      }),
    putBlob: (sha, bytes) =>
      use(undefined, async (d) => {
        const cap = options.blobCap ?? BLOB_CAP_BYTES;
        if (bytes.byteLength > cap) return;
        const key = k("blob", sha);
        const tx = d.transaction(["blobs", "blobmeta"], "readwrite");
        await tx.objectStore("blobs").put({ key, bytes: bytes.slice() });
        await tx.objectStore("blobmeta").put({ key, size: bytes.byteLength, used: now() });
        await tx.done;
        // Over the cap: drop the least recently used until it fits.
        const sizes = await d.getAllFromIndex("blobmeta", "used");
        let total = sizes.reduce((sum, m) => sum + m.size, 0);
        for (const m of sizes) {
          if (total <= cap) break;
          if (m.key === key) continue;
          const drop = d.transaction(["blobs", "blobmeta"], "readwrite");
          await drop.objectStore("blobs").delete(m.key);
          await drop.objectStore("blobmeta").delete(m.key);
          await drop.done;
          total -= m.size;
        }
      }),
    close() {
      closed = true;
      void opening?.then((d) => d?.close());
    },
  };
}

/** Deletes the whole History cache (Disconnect, "Sign out and clear this computer"). */
export async function deleteHistoryDb(name = HISTORY_DB): Promise<void> {
  await deleteDB(name);
}
