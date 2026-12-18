/// <reference types="node" />
// The logic of scripts/find-themes.mjs, kept apart so src/theme/find-themes.test.ts can test it
// without the network. This is a maintainer tool: it suggests theme candidates in a report for a
// person to review; it adds nothing to the app, runs neither in the browser nor in the build, and
// reads everything it fetches as untrusted text (parsed as JSON, escaped for Markdown, never
// executed or imported). Node 24 loads this file as TypeScript directly, so it uses type syntax
// that can be erased (no enums, no parameter properties) and `import type` for types.
import { isAbsolute, relative, resolve, sep } from "node:path";

// ---------------------------------------------------------------- licences

export type LicenceStatus = "permissive" | "unclear" | "copyleft";

/** The status words of the report: the third one is also what a theme with no licence at all gets. */
export const STATUS_TEXT: Record<LicenceStatus, string> = {
  permissive: "permissive licence: can be considered",
  unclear: "licence unclear or missing: skip",
  copyleft: "copyleft/proprietary: skip",
};

/** SPDX identifiers (lower case) of the licences ExecFlow accepts for a palette: MIT, Apache, BSD, ISC, CC0, Unlicense. */
const PERMISSIVE = new Set(["mit", "apache-2.0", "bsd-2-clause", "bsd-3-clause", "0bsd", "isc", "cc0-1.0", "unlicense"]);
const COPYLEFT = /^(a?gpl|lgpl|mpl|epl|eupl|cddl|osl|sspl|busl|cc-by-(nc|sa|nd)|licenseref-proprietary|proprietary|commons-clause|polyform|fsl)/;

/**
 * The status of the licence GitHub reports (its SPDX id). A repository with no licence is all rights
 * reserved, however popular its theme: it is "unclear or missing", never "can be considered". An
 * expression (MIT OR GPL-3.0) is never passed as permissive: it is copyleft when a part is, else unclear.
 */
export function classifyLicence(spdx: string | null | undefined): LicenceStatus {
  const s = (spdx ?? "").trim().toLowerCase();
  if (!s) return "unclear";
  if (/[\s()]/.test(s)) {
    const parts = s.split(/\s+(?:and|or|with)\s+|[()]/).map((p) => p.trim()).filter(Boolean);
    return parts.some((p) => COPYLEFT.test(p)) ? "copyleft" : "unclear";
  }
  if (PERMISSIVE.has(s)) return "permissive";
  return COPYLEFT.test(s) ? "copyleft" : "unclear";
}

// ---------------------------------------------------------------- untrusted text

/**
 * A fetched value as safe, short, single-line text: only strings and finite numbers are kept; control
 * characters (a newline, a terminal escape) become a space, and format characters (bidi overrides,
 * zero-width characters) are removed; the length is capped.
 */
export function clean(value: unknown, max = 200): string {
  let s = typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  s = s.replace(/[\p{Cf}\p{Co}\p{Cs}]/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 3)).join("")}...` : s;
}

/** Text for a Markdown table cell or line: no HTML, no markup, no autolinks. */
export function mdText(value: unknown, max = 200): string {
  return clean(value, max)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]()#!|~]/g, "\\$&")
    .replace(/:\/\//g, "\\://")
    .replace(/\bwww\./gi, "www\\.");
}

/** An absolute https URL as a normal string, or null: no other scheme, no credentials, a host, a sane length. */
export function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
  return u.href;
}

/** A Markdown link when the URL is https; otherwise only the escaped text, never a link. */
export function mdLink(text: unknown, url: unknown): string {
  const label = mdText(text, 100);
  const href = safeHttpsUrl(url);
  if (!href) return label;
  const dest = href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\|/g, "%7C").replace(/\s/g, "%20");
  return `[${label}](${dest})`;
}

// ---------------------------------------------------------------- repositories and paths

export interface RepoRef {
  owner: string;
  repo: string;
  url: string;
}

/** owner and repo from the repository field an extension publishes, only for a plain github.com address. */
export function parseRepoUrl(raw: unknown): RepoRef | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s || s.length > 300) return null;
  s = s.replace(/^git\+/i, "");
  const ssh = /^git@github\.com:(.+)$/i.exec(s);
  if (ssh) s = `https://github.com/${ssh[1]}`;
  else if (!s.includes("://") && /^(www\.)?github\.com\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!["https:", "http:", "git:"].includes(u.protocol) || u.username || u.password) return null;
  if (!["github.com", "www.github.com"].includes(u.hostname.toLowerCase())) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === "." || repo === "..") return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

/** Whether reports may be written there: outside the repository, or in its git-ignored .claude folder; never the tracked tree. */
export function isAllowedOutDir(repoRoot: string, dir: string): boolean {
  const rel = relative(resolve(repoRoot), resolve(dir));
  if (rel === "") return false;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return true;
  return rel.split(sep)[0] === ".claude";
}

// ---------------------------------------------------------------- names

/** Lower case, accents and punctuation folded to single spaces, so "Rose-Pine" and "rose pine" meet. */
export function foldName(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").toLowerCase().trim();
}

export interface KnownFamily {
  id: string;
  name: string;
  variants?: readonly { id: string; label: string }[];
}

export interface NameInfo {
  displayName: string;
  name: string;
  namespace?: string;
  description?: string;
}

/** Icon packs and fonts are in the registry's "Themes" category too, but they are not colour themes. */
export function isColourThemeCandidate(x: NameInfo): boolean {
  const names = `${x.displayName} ${x.name}`;
  if (/\bicons?\b/i.test(names) || /\bfonts?\b/i.test(names)) return false;
  return !/\b(file|folder|product) icons?\b|\bicon (theme|pack)\b|\b(programming|monospace|coding) font\b/i.test(x.description ?? "");
}

/**
 * The words a family can be found under: its name, its id and its name without a trailing "Style" or
 * "Pro" ("GitHub-style" is "GitHub Theme" on the registry). ExecFlow's own families are found only by
 * their whole name, so a theme called "Slate" is not taken for ExecFlow Slate.
 */
function familyKeys(f: KnownFamily): string[] {
  const name = foldName(f.name);
  const own = name.startsWith("execflow ");
  const keys = new Set([name, ...(own ? [] : [foldName(f.id), name.replace(/ (style|pro)$/, "")])]);
  return [...keys].filter((k) => k.length >= 3);
}

/**
 * The family of ExecFlow whose name the candidate carries as whole words ("Dracula Official",
 * "Catppuccin for VSCode"), or null. When several match, the one named first wins. It can match a
 * different theme that shares a word ("Gruvbox Material"): the report says which family matched so
 * a person can look.
 */
export function matchOwned(x: Pick<NameInfo, "displayName" | "name" | "namespace">, known: readonly KnownFamily[]): KnownFamily | null {
  for (const text of [x.displayName, x.name]) {
    const folded = ` ${foldName(text ?? "")} `;
    if (folded.trim() === "") continue;
    let best: { f: KnownFamily; at: number; len: number } | null = null;
    for (const f of known) {
      for (const key of familyKeys(f)) {
        const at = folded.indexOf(` ${key} `);
        if (at < 0) continue;
        if (!best || at < best.at || (at === best.at && key.length > best.len)) best = { f, at, len: key.length };
      }
    }
    if (best) return best.f;
  }
  return null;
}

// ---------------------------------------------------------------- ranking

export interface Candidate {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  registryUrl: string | null;
  repositoryUrl: string | null;
  repository: { owner: string; repo: string } | null;
  licenceSpdx: string | null;
  licenceStatus: LicenceStatus;
  stars: number | null;
  pushedAt: string | null;
  archived: boolean | null;
  downloads: number;
  rating: number;
  reviewCount: number;
  updated: string;
  alreadyHave: string | null;
  note: string;
  score: number;
  registryLicence?: string | null;
}

const DAY = 86_400_000;

/**
 * An approximation of "trending" from what the registry reports: downloads on a log scale (a million is
 * 6), +1 for an update in the last 90 days (+0.5 within a year), +rating/5 once at least three people
 * rated it. It orders a list for a person to read; it is not a measure of quality.
 */
export function trendingScore(x: { downloads: number; rating: number; reviewCount: number; updated: string }, now: number): number {
  const dl = Number.isFinite(x.downloads) && x.downloads > 0 ? x.downloads : 0;
  let s = Math.log10(Math.max(dl, 1));
  if (Number.isFinite(x.rating) && x.rating > 0 && Number.isFinite(x.reviewCount) && x.reviewCount >= 3) s += Math.min(x.rating, 5) / 5;
  const age = (now - Date.parse(x.updated)) / DAY;
  if (Number.isFinite(age) && age >= -1) s += age <= 90 ? 1 : age <= 365 ? 0.5 : 0;
  return s;
}

/** The candidates worth a repository and licence lookup, best first: themes the app already has are not looked up. */
export function pickForLookup(list: readonly Candidate[], n: number): Candidate[] {
  return list
    .filter((c) => c.alreadyHave === null)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, "en"))
    .slice(0, Math.max(0, n));
}

const STATUS_RANK: Record<LicenceStatus, number> = { permissive: 0, unclear: 1, copyleft: 2 };

/** Report order: new themes before the ones the app has, then permissive, unclear, copyleft, then by score. */
export function reportOrder(list: readonly Candidate[]): Candidate[] {
  return [...list].sort(
    (a, b) =>
      Number(a.alreadyHave !== null) - Number(b.alreadyHave !== null) ||
      STATUS_RANK[a.licenceStatus] - STATUS_RANK[b.licenceStatus] ||
      b.score - a.score ||
      a.id.localeCompare(b.id, "en"),
  );
}

// ---------------------------------------------------------------- the polite client

export class RateLimitError extends Error {
  status: number;
  host: string;
  constructor(message: string, status: number, host: string) {
    super(message);
    this.name = "RateLimitError";
    this.status = status;
    this.host = host;
  }
}

export class HttpError extends Error {
  status: number;
  host: string;
  constructor(message: string, status: number, host: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.host = host;
  }
}

export const OPEN_VSX_HOST = "open-vsx.org";
export const GITHUB_HOST = "api.github.com";
const ALLOWED_HOSTS = [OPEN_VSX_HOST, GITHUB_HOST];
/** The API version GitHub documents as its default, supported until 2028. */
const GITHUB_API_VERSION = "2022-11-28";

export interface ClientOptions {
  fetchImpl: typeof fetch;
  /** Names the tool only: no person, no address. */
  userAgent: string;
  /** Sent to api.github.com only; never printed, never written. */
  token?: string;
  budget: number;
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
}

export interface Client {
  getJson(url: string): Promise<unknown>;
  used(): number;
  remaining(): number;
  authenticated(): boolean;
}

/**
 * One request at a time with a pause between them, a hard request budget, a timeout and a size cap on
 * every request, and only the two hosts the script is built for (Open VSX and the GitHub REST API). A 403
 * or 429, or an answer that says no requests are left, throws RateLimitError: it is an error, not a result,
 * and nothing is retried.
 */
export function createClient(o: ClientOptions): Client {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const gapMs = o.gapMs ?? 500;
  const timeoutMs = o.timeoutMs ?? 15_000;
  const maxBytes = o.maxBytes ?? 2_000_000;
  const limits = new Map<string, { remaining: number; resetAt: number | null }>();
  let used = 0;

  const waitText = (retryAfter: number | null, resetAt: number | null): string => {
    if (retryAfter !== null) return `Retry after ${retryAfter} s (about ${Math.max(1, Math.ceil(retryAfter / 60))} min).`;
    if (resetAt !== null) return `The window resets in about ${Math.max(1, Math.ceil((resetAt - now()) / 60_000))} min.`;
    return "Try again later (GitHub's unauthenticated allowance is 60 requests an hour).";
  };

  const number = (h: Headers, name: string): number | null => {
    const v = h.get(name);
    if (v === null || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  async function readBody(res: Response, host: string): Promise<unknown> {
    const declared = number(res.headers, "content-length");
    if (declared !== null && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`response from ${host} is too large (over ${maxBytes} bytes)`);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`response from ${host} is too large (over ${maxBytes} bytes)`);
        }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error(`response from ${host} is not JSON`);
    }
  }

  async function getJson(url: string): Promise<unknown> {
    let target = url;
    for (let hop = 0; hop < 2; hop++) {
      let u: URL;
      try {
        u = new URL(target);
      } catch {
        throw new Error("request is not allowed: not a URL");
      }
      if (u.protocol !== "https:" || !ALLOWED_HOSTS.includes(u.hostname) || u.port || u.username || u.password) {
        throw new Error(`request to ${clean(u.hostname, 80)} is not allowed`);
      }
      const host = u.hostname;
      if (used >= o.budget) throw new Error(`request budget (${o.budget}) reached`);
      const state = limits.get(host);
      if (state && state.remaining <= 0 && (state.resetAt === null || state.resetAt > now())) {
        throw new RateLimitError(`${host} reported no requests left. ${waitText(null, state.resetAt)}`, 429, host);
      }
      if (used > 0) await sleep(gapMs);
      used++;
      const headers: Record<string, string> = { "user-agent": o.userAgent, accept: "application/json" };
      if (host === GITHUB_HOST) {
        headers.accept = "application/vnd.github+json";
        headers["x-github-api-version"] = GITHUB_API_VERSION;
        if (o.token) headers.authorization = `Bearer ${o.token}`;
      }
      const res = await o.fetchImpl(u.href, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });

      const remaining = number(res.headers, "x-ratelimit-remaining");
      const resetRaw = number(res.headers, "x-ratelimit-reset");
      // GitHub sends an epoch time; Open VSX sends the seconds until the allowance is full again.
      const resetAt = resetRaw === null ? null : resetRaw > 1e9 ? resetRaw * 1000 : now() + resetRaw * 1000;
      if (remaining !== null) limits.set(host, { remaining, resetAt });

      if (res.status === 429 || res.status === 403) {
        await res.body?.cancel().catch(() => {});
        throw new RateLimitError(`${host} answered ${res.status}: the rate limit is reached. ${waitText(number(res.headers, "retry-after"), resetAt)} Nothing was retried.`, res.status, host);
      }
      if ([301, 302, 307, 308].includes(res.status)) {
        await res.body?.cancel().catch(() => {});
        const next = res.headers.get("location");
        if (!next || hop > 0) throw new HttpError(`${host} answered ${res.status} with no usable redirect`, res.status, host);
        target = new URL(next, u).href;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new HttpError(`${host} answered ${res.status}`, res.status, host);
      }
      return readBody(res, host);
    }
    throw new Error("too many redirects");
  }

  return { getJson, used: () => used, remaining: () => Math.max(0, o.budget - used), authenticated: () => Boolean(o.token) };
}

// ---------------------------------------------------------------- offline fixture

export interface Fixture {
  openvsx: { search: Record<string, unknown>; extensions?: Record<string, unknown> };
  github?: Record<string, unknown>;
}

/** A fetch that answers from a fixture file with the shapes of the two APIs, so tests and rehearsals never use the network. */
export function offlineFetch(fixture: Fixture): typeof fetch {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  return (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const parts = u.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
    if (u.hostname === OPEN_VSX_HOST && parts[0] === "api" && parts[1] === "-" && parts[2] === "search") {
      const body = fixture.openvsx.search[u.searchParams.get("sortBy") ?? "relevance"];
      return body === undefined ? json({ error: "no such fixture" }, 404) : json(body);
    }
    if (u.hostname === OPEN_VSX_HOST && parts[0] === "api" && parts.length === 3) {
      const body = fixture.openvsx.extensions?.[`${parts[1]}/${parts[2]}`];
      return body === undefined ? json({ error: "not found" }, 404) : json(body);
    }
    if (u.hostname === GITHUB_HOST && parts[0] === "repos" && parts.length === 3) {
      const body = fixture.github?.[`${parts[1]}/${parts[2]}`];
      return body === undefined ? json({ message: "Not Found" }, 404) : json(body);
    }
    return json({ error: "no such fixture" }, 404);
  }) as typeof fetch;
}

// ---------------------------------------------------------------- the run

export interface FindOptions {
  client: Client;
  known: readonly KnownFamily[];
  now: number;
  /** Shown in the report; the client enforces its own budget. */
  budget: number;
  minDownloads: number;
  /** How many candidates get a repository and licence lookup. */
  lookups: number;
  searchSize: number;
  ratingSize: number;
}

export interface Excluded {
  id: string;
  name: string;
  reason: string;
}

export interface Source {
  name: string;
  url: string;
  used: boolean;
  note: string;
}

export interface Report {
  generatedAt: string;
  params: Record<string, unknown>;
  sources: Source[];
  requests: { used: number; budget: number };
  authenticated: boolean;
  candidates: Candidate[];
  excluded: Excluded[];
  notes: string[];
  totals: { seen: number; considered: number };
}

/** Quoted from Microsoft's Marketplace terms (M264, 2025-10-20); see SOURCES in the report. */
const MARKETPLACE_CLAUSE = "intended for use only with In-Scope Products and Services";

export const SOURCES: readonly Source[] = [
  {
    name: "Open VSX Registry (search API, category Themes)",
    url: "https://open-vsx.org/swagger-ui/index.html",
    used: true,
    note: "Documented public API (OpenAPI at https://open-vsx.org/v3/api-docs); rate limits at https://github.com/EclipseFdn/open-vsx.org/wiki/Rate-limiting",
  },
  {
    name: "GitHub REST API (GET /repos/{owner}/{repo})",
    url: "https://docs.github.com/en/rest/repos/repos#get-a-repository",
    used: true,
    note: "Licence, stars, last push and archived flag; limits at https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api",
  },
  {
    name: "Visual Studio Marketplace",
    url: "https://cdn.vsassets.io/v/M264_20251020.18/_content/Microsoft-Visual-Studio-Marketplace-Terms-of-Use.pdf",
    used: false,
    note: `Not called. Its terms say offerings are "${MARKETPLACE_CLAUSE}", and its query API is not documented for other clients.`,
  },
];

interface Seen {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  downloads: number;
  rating: number;
  reviewCount: number;
  updated: string;
  validNames: boolean;
}

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

function searchUrl(sortBy: string, size: number): string {
  const q = new URLSearchParams({ category: "Themes", sortBy, sortOrder: "desc", size: String(size), offset: "0" });
  return `https://${OPEN_VSX_HOST}/api/-/search?${q.toString()}`;
}

function toSeen(raw: unknown): Seen | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const namespace = clean(r.namespace, 100);
  const name = clean(r.name, 100);
  if (!namespace || !name) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    id: `${namespace}.${name}`,
    namespace,
    name,
    displayName: clean(r.displayName, 100) || name,
    description: clean(r.description, 300),
    downloads: num(r.downloadCount),
    rating: num(r.averageRating),
    reviewCount: num(r.reviewCount),
    updated: clean(r.timestamp, 40),
    validNames: typeof r.namespace === "string" && typeof r.name === "string" && PLAIN.test(r.namespace) && PLAIN.test(r.name),
  };
}

async function searchList(client: Client, sortBy: string, size: number): Promise<unknown[]> {
  const body = await client.getJson(searchUrl(sortBy, size));
  const list = typeof body === "object" && body !== null ? (body as { extensions?: unknown }).extensions : undefined;
  if (!Array.isArray(list)) throw new Error(`Open VSX search (${sortBy}) did not answer with a list of extensions`);
  return list;
}

/** One run: two searches, then a repository and licence lookup for the best new candidates, within the request budget. */
export async function findThemes(o: FindOptions): Promise<Report> {
  const merged = new Map<string, Seen>();
  for (const [sortBy, size] of [["downloadCount", o.searchSize], ["rating", o.ratingSize]] as const) {
    for (const raw of await searchList(o.client, sortBy, size)) {
      const s = toSeen(raw);
      if (!s) continue;
      const prev = merged.get(s.id);
      if (!prev || s.downloads > prev.downloads) merged.set(s.id, s);
    }
  }

  const excluded: Excluded[] = [];
  const candidates: Candidate[] = [];
  for (const s of merged.values()) {
    if (!isColourThemeCandidate(s)) {
      excluded.push({ id: s.id, name: s.displayName, reason: "an icon pack or a font, not a colour theme" });
      continue;
    }
    if (s.downloads < o.minDownloads) {
      excluded.push({ id: s.id, name: s.displayName, reason: `under ${o.minDownloads} downloads` });
      continue;
    }
    const owned = matchOwned(s, o.known);
    candidates.push({
      id: s.id, namespace: s.namespace, name: s.name, displayName: s.displayName, description: s.description,
      registryUrl: s.validNames ? `https://open-vsx.org/extension/${s.namespace}/${s.name}` : null,
      repositoryUrl: null, repository: null, licenceSpdx: null, licenceStatus: "unclear", stars: null, pushedAt: null, archived: null,
      downloads: s.downloads, rating: s.rating, reviewCount: s.reviewCount, updated: s.updated,
      alreadyHave: owned ? owned.id : null,
      note: owned ? `name matches the ${clean(owned.name, 60)} family already in ExecFlow: check it is the same theme` : "",
      score: trendingScore({ downloads: s.downloads, rating: s.rating, reviewCount: s.reviewCount, updated: s.updated }, o.now),
    });
  }
  excluded.sort((a, b) => a.id.localeCompare(b.id, "en"));

  const validById = new Map([...merged.values()].map((s) => [s.id, s.validNames]));
  const notes: string[] = [];
  const picked = pickForLookup(candidates, o.lookups);
  let budgetHit = false;
  const mark = (c: Candidate, text: string) => {
    c.note = c.note ? `${c.note}; ${text}` : text;
  };

  for (const c of picked) {
    if (!validById.get(c.id)) {
      mark(c, "not looked up: the registry name is not a plain name");
      continue;
    }
    if (budgetHit || o.client.remaining() < 1) {
      budgetHit = true;
      mark(c, "not checked (request budget reached)");
      continue;
    }
    let meta: Record<string, unknown> = {};
    try {
      const body = await o.client.getJson(`https://${OPEN_VSX_HOST}/api/${encodeURIComponent(c.namespace)}/${encodeURIComponent(c.name)}`);
      if (typeof body === "object" && body !== null) meta = body as Record<string, unknown>;
    } catch (e) {
      if (e instanceof RateLimitError) throw e;
      mark(c, `registry lookup failed: ${clean(e instanceof Error ? e.message : "error", 80)}`);
      continue;
    }
    c.registryLicence = clean(meta.license, 40) || null;
    const repo = parseRepoUrl(meta.repository);
    c.repositoryUrl = repo ? repo.url : safeHttpsUrl(meta.repository);
    if (!repo) {
      mark(c, c.repositoryUrl ? "repository is not on GitHub: licence not checked" : "no usable repository link in the registry");
      continue;
    }
    c.repository = { owner: repo.owner, repo: repo.repo };
    if (o.client.remaining() < 1) {
      budgetHit = true;
      mark(c, "not checked (request budget reached)");
      continue;
    }
    try {
      const gh = await o.client.getJson(`https://${GITHUB_HOST}/repos/${repo.owner}/${repo.repo}`);
      const g = (typeof gh === "object" && gh !== null ? gh : {}) as Record<string, unknown>;
      const lic = typeof g.license === "object" && g.license !== null ? (g.license as Record<string, unknown>).spdx_id : null;
      c.licenceSpdx = clean(lic, 40) || null;
      c.licenceStatus = classifyLicence(c.licenceSpdx);
      c.stars = typeof g.stargazers_count === "number" && Number.isFinite(g.stargazers_count) ? g.stargazers_count : null;
      c.pushedAt = clean(g.pushed_at, 40) || null;
      c.archived = typeof g.archived === "boolean" ? g.archived : null;
      if (!c.licenceSpdx) mark(c, "GitHub reports no licence: all rights reserved");
    } catch (e) {
      if (e instanceof RateLimitError) throw e;
      mark(c, `GitHub lookup failed: ${clean(e instanceof Error ? e.message : "error", 80)}`);
    }
  }

  // Candidates that were never picked (below the lookup count) are not checked either.
  const pickedIds = new Set(picked.map((c) => c.id));
  for (const c of candidates) if (c.alreadyHave === null && !pickedIds.has(c.id)) mark(c, "not checked (below the lookup limit)");
  if (budgetHit) {
    const n = candidates.filter((c) => c.note.includes("request budget reached")).length;
    notes.push(`Request budget (${o.budget}) reached: ${n} candidate(s) were not checked for repository and licence. Run again with a larger --budget, or with a GITHUB_TOKEN in the environment, if they matter.`);
  }
  notes.push("A theme the app already has is listed but not looked up. A match is by name: check it is the same theme.");

  return {
    generatedAt: new Date(o.now).toISOString(),
    params: { category: "Themes", searchSize: o.searchSize, ratingSize: o.ratingSize, minDownloads: o.minDownloads, lookups: o.lookups },
    sources: SOURCES.map((s) => ({ ...s })),
    requests: { used: o.client.used(), budget: o.budget },
    authenticated: o.client.authenticated(),
    candidates,
    excluded,
    notes,
    totals: { seen: merged.size, considered: candidates.length },
  };
}

// ---------------------------------------------------------------- the report

const num = (n: number | null | undefined): string => (typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US") : "");
const day = (s: string | null): string => (s ? mdText(s.slice(0, 10), 10) : "");

/** The Markdown report: every fetched string is escaped, and only https URLs become links. */
export function renderMarkdown(r: Report): string {
  const out: string[] = [];
  out.push("# Theme candidates", "");
  out.push(`Generated ${mdText(r.generatedAt, 40)} by scripts/find-themes.mjs. This report only suggests. A person checks each licence in the repository's own LICENSE file and takes the palette from the theme's published source, then adds the theme by hand. Nothing here was added to ExecFlow.`, "");
  out.push(`Requests used: ${r.requests.used} of ${r.requests.budget}. GitHub token used: ${r.authenticated ? "yes" : "no"}. Registry text below is the registry's own, escaped; popularity is what the registry reports.`, "");
  out.push("## Sources", "");
  for (const s of r.sources) out.push(`- ${s.used ? "Used" : "Not used"}: ${mdLink(s.name, s.url)}. ${mdText(s.note, 400)}`);
  out.push("");
  out.push("## Candidates", "");
  out.push(`${r.totals.considered} candidate(s) of ${r.totals.seen} seen. Order: new themes first, permissive licence first, then trending score (downloads, recent update, rating).`, "");
  out.push("| Name | Publisher | Registry | Repository | Licence (GitHub) | Status | Downloads | Rating | Last update | Stars | Last push | Archived | Already in ExecFlow | Note |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const c of reportOrder(r.candidates)) {
    const repoLabel = c.repository ? `${c.repository.owner}/${c.repository.repo}` : "link";
    out.push(
      `| ${[
        mdText(c.displayName, 80),
        mdText(c.namespace, 60),
        mdLink(c.id, c.registryUrl),
        c.repositoryUrl ? mdLink(repoLabel, c.repositoryUrl) : "",
        mdText(c.licenceSpdx ?? "none reported", 40),
        mdText(STATUS_TEXT[c.licenceStatus], 60),
        num(c.downloads),
        c.reviewCount >= 1 ? `${mdText(c.rating.toFixed(1), 5)} (${num(c.reviewCount)})` : "",
        day(c.updated),
        num(c.stars),
        day(c.pushedAt),
        c.archived === null ? "" : c.archived ? "yes" : "no",
        c.alreadyHave ? `already in ExecFlow (${mdText(c.alreadyHave, 40)})` : "no",
        mdText(c.note, 200),
      ]
        .map((cell) => (cell === "" ? " " : cell))
        .join(" | ")} |`,
    );
  }
  out.push("");
  if (r.excluded.length) {
    out.push("## Left out", "");
    for (const x of r.excluded) out.push(`- ${mdText(x.id, 100)} (${mdText(x.name, 80)}): ${mdText(x.reason, 100)}`);
    out.push("");
  }
  if (r.notes.length) {
    out.push("## Notes", "");
    for (const n of r.notes) out.push(`- ${mdText(n, 400)}`);
    out.push("");
  }
  return out.join("\n");
}
