// History's reads from GitHub (Developer profile, stage 1: read-only). Two REST endpoints, both
// under Contents: read, through the sync client's own request path (github.ts readCommits: same
// token, headers, timeout, 401 and rate-limit rules):
// - List commits: GET /repos/{o}/{r}/commits?sha=&path=&per_page=&page= (per_page at most 100).
// - Get a commit: GET /repos/{o}/{r}/commits/{sha}?per_page=&page= (its files, 300 a page, up to
//   3000; "sha" of a file may be null, and binary files have no patch).
// https://docs.github.com/en/rest/commits/commits
//
// Everything in an answer is untrusted: commit messages, names, dates and file names are checked
// for type, capped in length, and kept as plain strings (the view shows them through shown() as
// text, never as markup). Patch text is never read: diffs are computed in the browser from blobs.
// Pages are asked for by number (page + 1 while the Link header names a next page); a URL from an
// answer is never followed, so no answer can send a request (or the token) elsewhere.
import { tryNormalizePath } from "../core/paths";
import { GitHubError, type GitHubClient } from "./github";

/** GitHub's largest page for List commits. */
export const COMMITS_PER_PAGE = 100;
/** Get a commit lists 300 files a page, up to 3000 files: at most 10 pages are ever asked for. */
export const FILES_PER_PAGE = 300;
export const MAX_FILE_PAGES = 10;
/** Caps on untrusted text kept from an answer. */
export const MAX_MESSAGE = 4096;
export const MAX_NAME = 200;
export const MAX_PATH = 4096;

export interface CommitSummary {
  sha: string;
  tree: string;
  parents: string[];
  /** The whole message, capped at MAX_MESSAGE characters. */
  message: string;
  /** The git author's name ("" when GitHub gives none), capped at MAX_NAME. */
  author: string;
  /** The author date as an ISO 8601 string, or null when GitHub's isn't a date. */
  date: string | null;
}

export const FILE_STATUSES = ["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"] as const;
export type FileStatus = (typeof FILE_STATUSES)[number];

export interface CommitFile {
  path: string;
  /** Renamed (and copied) files: the name before. */
  previousPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** False when the name isn't one a workspace can hold (".." parts, empty parts): listed, never compared. */
  clean: boolean;
}

export interface CommitPage {
  commits: CommitSummary[];
  next: boolean;
  etag: string | null;
}

export interface CommitFilesPage {
  commit: CommitSummary;
  files: CommitFile[];
  next: boolean;
}

const SHA = /^[0-9a-f]{40}$/;
const isSha = (v: unknown): v is string => typeof v === "string" && SHA.test(v);
const field = (data: unknown, key: string): unknown => (data && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined);

function unreadable(op: "listCommits" | "getCommitFiles"): GitHubError {
  const label = op === "listCommits" ? "Reading the commit list" : "Reading what a commit changed";
  return new GitHubError("server", 200, op, `${label} failed: GitHub sent an answer ExecFlow couldn't read`);
}

/** The List commits path for `branch`, one `path` (or every file) and page `page` (from 1). */
export function listCommitsPath(branch: string, path: string | null, page: number): string {
  if (!Number.isInteger(page) || page < 1) throw new TypeError("History: the page must be a whole number from 1");
  const query = new URLSearchParams({ sha: branch });
  if (path !== null) query.set("path", path);
  query.set("per_page", String(COMMITS_PER_PAGE));
  query.set("page", String(page));
  return `/commits?${query.toString()}`;
}

export function commitFilesPath(sha: string, page: number): string {
  if (!isSha(sha)) throw new TypeError("History: a commit must be a 40-character git object id");
  if (!Number.isInteger(page) || page < 1 || page > MAX_FILE_PAGES) throw new TypeError("History: the file page is out of range");
  return `/commits/${sha}?per_page=${FILES_PER_PAGE}&page=${page}`;
}

const cap = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

function isoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** One commit object of either endpoint, checked; null when it isn't one. */
export function readCommit(item: unknown): CommitSummary | null {
  const sha = field(item, "sha");
  const inner = field(item, "commit");
  const tree = field(field(inner, "tree"), "sha");
  const parents = field(item, "parents");
  const message = field(inner, "message");
  if (!isSha(sha) || !isSha(tree) || !Array.isArray(parents) || typeof message !== "string") return null;
  const parentShas: string[] = [];
  for (const p of parents.slice(0, 16)) {
    const s = field(p, "sha");
    if (!isSha(s)) return null;
    parentShas.push(s);
  }
  const author = field(inner, "author");
  const name = field(author, "name");
  return {
    sha,
    tree,
    parents: parentShas,
    message: cap(message, MAX_MESSAGE),
    author: typeof name === "string" ? cap(name, MAX_NAME) : "",
    date: isoDate(field(author, "date")) ?? isoDate(field(field(inner, "committer"), "date")),
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** One entry of a commit's file list, checked; null when it isn't one. An unknown status is "changed". */
export function readFile(item: unknown): CommitFile | null {
  const path = field(item, "filename");
  if (typeof path !== "string" || path === "" || path.length > MAX_PATH) return null;
  const status = field(item, "status");
  const previous = field(item, "previous_filename");
  const file: CommitFile = {
    path,
    status: typeof status === "string" && (FILE_STATUSES as readonly string[]).includes(status) ? (status as FileStatus) : "changed",
    additions: count(field(item, "additions")),
    deletions: count(field(item, "deletions")),
    clean: tryNormalizePath(path) === path,
  };
  if (typeof previous === "string" && previous !== "" && previous.length <= MAX_PATH) {
    file.previousPath = previous;
    if (tryNormalizePath(previous) !== previous) file.clean = false;
  }
  return file;
}

/** List commits, newest first. "unchanged": the etag still holds (a 304; free of the rate limit). */
export async function listCommits(
  client: GitHubClient,
  q: { branch: string; path: string | null; page: number },
  etag?: string | null,
): Promise<{ state: "unchanged" } | { state: "ok"; page: CommitPage }> {
  const answer = await client.readCommits("listCommits", listCommitsPath(q.branch, q.path, q.page), etag);
  if (answer.state === "unchanged") return answer;
  if (!Array.isArray(answer.data)) throw unreadable("listCommits");
  const commits: CommitSummary[] = [];
  // A page holds at most COMMITS_PER_PAGE commits: anything past that is not read.
  for (const item of answer.data.slice(0, COMMITS_PER_PAGE)) {
    const c = readCommit(item);
    if (!c) throw unreadable("listCommits");
    commits.push(c);
  }
  return { state: "ok", page: { commits, next: answer.next && commits.length > 0, etag: answer.etag } };
}

/** One page of a commit's files (page 1 to MAX_FILE_PAGES), with the commit itself. */
export async function getCommitFiles(client: GitHubClient, sha: string, page: number): Promise<CommitFilesPage> {
  const answer = await client.readCommits("getCommitFiles", commitFilesPath(sha, page));
  if (answer.state === "unchanged") throw unreadable("getCommitFiles");
  const commit = readCommit(answer.data);
  const list = field(answer.data, "files");
  if (!commit || commit.sha !== sha || !Array.isArray(list)) throw unreadable("getCommitFiles");
  const files: CommitFile[] = [];
  for (const item of list.slice(0, FILES_PER_PAGE)) {
    const f = readFile(item);
    if (!f) throw unreadable("getCommitFiles");
    files.push(f);
  }
  return { commit, files, next: answer.next && page < MAX_FILE_PAGES && files.length > 0 };
}
