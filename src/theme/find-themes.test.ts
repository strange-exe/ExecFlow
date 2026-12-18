/// <reference types="node" />
// The maintainer script scripts/find-themes.mjs suggests theme candidates for a person to review. Its
// logic lives in scripts/find-themes-lib.ts so it can be tested here without the network: ranking,
// licence classification, "already have it" matching, Markdown escaping of hostile registry text,
// rate-limit handling and the offline mode. Nothing here opens a socket (fetch is replaced).
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAMILIES } from "./families";
import {
  RateLimitError, STATUS_TEXT, classifyLicence, clean, createClient, findThemes, foldName, isAllowedOutDir, isColourThemeCandidate,
  matchOwned, mdLink, mdText, offlineFetch, parseRepoUrl, pickForLookup, renderMarkdown, reportOrder, trendingScore,
  type Candidate, type Fixture,
} from "../../scripts/find-themes-lib";

const NOW = Date.parse("2026-12-18T00:00:00Z");
const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const bidi = String.fromCodePoint(0x202e);
const zeroWidth = String.fromCodePoint(0x200b);
const eAcute = String.fromCodePoint(0xe9);
/** Not a credential: a placeholder built so that no secret scanner mistakes it for one. */
const FAKE_TOKEN = ["fake", "token", "for", "tests"].join("-");

afterEach(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------- licence classification

describe("classifyLicence", () => {
  it("puts MIT, Apache-2.0, BSD, ISC, CC0 and Unlicense in 'can be considered'", () => {
    for (const id of ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "CC0-1.0", "Unlicense", "0BSD", "mit"]) {
      expect(classifyLicence(id), id).toBe("permissive");
    }
    expect(STATUS_TEXT.permissive).toBe("permissive licence: can be considered");
  });

  it("treats a missing licence as all rights reserved: skip", () => {
    for (const id of [null, undefined, "", "NOASSERTION", "NONE", "OTHER", "  ", "some-custom-text"]) {
      expect(classifyLicence(id as string | null | undefined), String(id)).toBe("unclear");
    }
    expect(STATUS_TEXT.unclear).toBe("licence unclear or missing: skip");
  });

  it("puts copyleft and non-free licences in their own skip", () => {
    for (const id of ["GPL-3.0", "GPL-2.0-only", "LGPL-2.1", "AGPL-3.0-or-later", "MPL-2.0", "EPL-2.0", "CC-BY-SA-4.0", "CC-BY-NC-4.0", "CC-BY-ND-4.0", "BUSL-1.1", "SSPL-1.0", "LicenseRef-proprietary"]) {
      expect(classifyLicence(id), id).toBe("copyleft");
    }
    expect(STATUS_TEXT.copyleft).toBe("copyleft/proprietary: skip");
  });

  it("does not let an expression slip a copyleft licence through (MIT OR GPL is not a plain MIT)", () => {
    expect(classifyLicence("MIT OR GPL-3.0")).toBe("copyleft");
    expect(classifyLicence("Apache-2.0 AND MIT")).toBe("unclear");
  });
});

// ---------------------------------------------------------------- already have it

describe("matchOwned", () => {
  const known = FAMILIES.map((f) => ({ id: f.id, name: f.name, variants: f.variants.map((v) => ({ id: v.id, label: v.label })) }));
  const match = (displayName: string, name = "x", namespace = "pub") => matchOwned({ displayName, name, namespace }, known)?.id ?? null;

  it("finds a family by its name however the extension spells it", () => {
    expect(match("Dracula Official")).toBe("dracula");
    expect(match("Catppuccin for VSCode")).toBe("catppuccin");
    expect(match("Tokyo Night")).toBe("tokyo-night");
    expect(match(`Ros${eAcute} Pine`)).toBe("rose-pine");
    expect(match("rose-pine", "rose-pine")).toBe("rose-pine");
    expect(match("Night Owl")).toBe("night-owl");
    expect(match("Material Theme")).toBe("material");
    expect(match("Gruvbox Material")).toBe("gruvbox");
    expect(match("One Dark Pro")).toBe("one-dark-pro");
    expect(match("Atom One Dark Theme", "one-dark-pro")).toBe("one-dark-pro");
    expect(match("GitHub Theme")).toBe("github");
    expect(match("Horizon Theme")).toBe("horizon");
    expect(match("Winter is Coming Theme")).toBe("winter-is-coming");
    expect(match("Sonokai")).toBe("sonokai");
  });

  it("falls back to the extension's own name when the display name is missing", () => {
    expect(matchOwned({ displayName: "", name: "vscode-theme-vitesse", namespace: "antfu" }, known)?.id).toBe("vitesse");
  });

  it("does not match on part of a word or on a generic word", () => {
    expect(match("Nordic Dark")).toBeNull();
    expect(match("Dark Modern Theme")).toBeNull();
    expect(match("Monokai Pro")).toBeNull();
    expect(match("Nightfall")).toBeNull();
    expect(match("Tomorrow Night Blue")).toBeNull();
    expect(match("Theme")).toBeNull();
    expect(match("")).toBeNull();
  });

  it("matches ExecFlow's own names only when the whole name is there", () => {
    expect(match("ExecFlow Slate")).toBe("slate");
    expect(match("Slate")).toBeNull();
  });

  it("folds case, accents and punctuation", () => {
    expect(foldName(`  Ros${eAcute}-Pine__Moon! `)).toBe("rose pine moon");
    expect(foldName("")).toBe("");
  });
});

// ---------------------------------------------------------------- ranking

describe("ranking", () => {
  const e = (over: Partial<Candidate>): Candidate => ({
    id: "p.x", namespace: "p", name: "x", displayName: "X", description: "", registryUrl: null, repositoryUrl: null, repository: null,
    licenceSpdx: null, licenceStatus: "unclear", stars: null, pushedAt: null, archived: null, downloads: 0, rating: 0, reviewCount: 0,
    updated: iso(30), alreadyHave: null, note: "", score: 0, ...over,
  });

  it("scores downloads on a log scale, with a bonus for recent updates and a trusted rating", () => {
    const base = trendingScore({ downloads: 100_000, rating: 0, reviewCount: 0, updated: iso(1000) }, NOW);
    expect(base).toBeCloseTo(5, 5);
    expect(trendingScore({ downloads: 100_000, rating: 0, reviewCount: 0, updated: iso(30) }, NOW)).toBeCloseTo(base + 1, 5);
    expect(trendingScore({ downloads: 100_000, rating: 0, reviewCount: 0, updated: iso(200) }, NOW)).toBeCloseTo(base + 0.5, 5);
    // A 5-star rating from one reviewer is noise; from several it counts.
    expect(trendingScore({ downloads: 100_000, rating: 5, reviewCount: 1, updated: iso(1000) }, NOW)).toBeCloseTo(base, 5);
    expect(trendingScore({ downloads: 100_000, rating: 5, reviewCount: 10, updated: iso(1000) }, NOW)).toBeCloseTo(base + 1, 5);
    // Bad input never makes NaN.
    expect(trendingScore({ downloads: Number.NaN, rating: Number.NaN, reviewCount: -3, updated: "not a date" }, NOW)).toBe(0);
  });

  it("looks up the most promising not-yet-owned candidates first, and never more than asked", () => {
    const list = [
      e({ id: "a.low", downloads: 1_000, updated: iso(900) }),
      e({ id: "a.big", downloads: 5_000_000, updated: iso(900) }),
      e({ id: "a.owned", downloads: 90_000_000, alreadyHave: "dracula" }),
      e({ id: "a.mid", downloads: 200_000, updated: iso(900) }),
    ].map((c) => ({ ...c, score: trendingScore({ downloads: c.downloads, rating: c.rating, reviewCount: c.reviewCount, updated: c.updated }, NOW) }));
    expect(pickForLookup(list, 2).map((c) => c.id)).toEqual(["a.big", "a.mid"]);
    expect(pickForLookup(list, 0)).toEqual([]);
    expect(pickForLookup(list, 99).map((c) => c.id)).toEqual(["a.big", "a.mid", "a.low"]);
  });

  it("orders the report: new and permissive first, then new and unclear, then copyleft, then themes already here", () => {
    const list = [
      e({ id: "z.owned", alreadyHave: "nord", licenceStatus: "permissive", score: 9 }),
      e({ id: "z.gpl", licenceStatus: "copyleft", score: 8 }),
      e({ id: "z.none", licenceStatus: "unclear", score: 7 }),
      e({ id: "z.mit-low", licenceStatus: "permissive", score: 1 }),
      e({ id: "z.mit-high", licenceStatus: "permissive", score: 4 }),
      e({ id: "a.mit-high", licenceStatus: "permissive", score: 4 }),
    ];
    expect(reportOrder(list).map((c) => c.id)).toEqual(["a.mit-high", "z.mit-high", "z.mit-low", "z.none", "z.gpl", "z.owned"]);
    expect(list[0].id).toBe("z.owned");
  });
});

// ---------------------------------------------------------------- Markdown from untrusted text

describe("Markdown output of untrusted text", () => {
  it("cleans control, bidi and zero-width characters and caps the length", () => {
    expect(clean(`a${bidi}b${zeroWidth}c\nd\te`, 50)).toBe("abc d e");
    expect(clean("x".repeat(500), 20)).toBe(`${"x".repeat(17)}...`);
    expect(clean(undefined)).toBe("");
    expect(clean({ toString: () => "no" } as unknown)).toBe("");
    expect(clean(42)).toBe("42");
  });

  it("writes an img tag with onerror as inert text", () => {
    const out = mdText('<img src=x onerror=alert(1)>');
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).toContain("&lt;img");
  });

  it("does not let a name build a link or an image", () => {
    const out = mdText("[click](javascript:alert(1)) ![p](https://evil.example/x.png)");
    expect(out).not.toMatch(/(^|[^\\])\]\(/);
    expect(out).not.toMatch(/(^|[^\\])!\[/);
    expect(mdText("a | b")).toBe("a \\| b");
    // A bare address in a name is not turned into a link by Markdown renderers that autolink.
    expect(mdText("see http://evil.example/x and www.evil.example")).not.toMatch(/https?:\/\/|www\./i);
    expect(mdText("`code` *em* _u_ # h")).not.toMatch(/(^|[^\\])[`*_#]/);
  });

  it("strips a bidi override from names and keeps the rest", () => {
    const out = mdText(`evil${bidi}gnp.exe`);
    expect(out).toBe("evilgnp.exe");
    expect([...out].some((ch) => ch.codePointAt(0) === 0x202e)).toBe(false);
  });

  it("links only https URLs; everything else is plain, escaped text", () => {
    expect(mdLink("Repo", "https://github.com/a/b")).toBe("[Repo](https://github.com/a/b)");
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>1</script>", "http://github.com/a/b", "ftp://x/y", "//evil.example/x", "not a url", "https://user:pw@evil.example/", "vbscript:x", ""]) {
      const out = mdLink("Repo", bad);
      expect(out, bad).not.toMatch(/\]\(/);
      expect(out, bad).not.toContain("<");
    }
    expect(mdLink("Repo", "javascript:alert(1)")).toContain("Repo");
  });

  it("keeps parentheses and angle brackets in a URL from ending the link early", () => {
    const out = mdLink("x", "https://example.com/a(b)c?q=<x>");
    expect(out.startsWith("[x](https://example.com/")).toBe(true);
    expect(out.slice(4, -1)).not.toMatch(/[()<> ]/);
  });

  it("renders a hostile candidate as a table row with no raw HTML and no javascript link", () => {
    const hostile: Candidate = {
      id: "evil.theme", namespace: "<script>x</script>", name: "n", displayName: '<img src=x onerror=alert(1)>', description: "](javascript:alert(1))",
      registryUrl: "javascript:alert(1)", repositoryUrl: "data:text/html;base64,AAAA", repository: null, licenceSpdx: "MIT|**", licenceStatus: "unclear",
      stars: 1, pushedAt: iso(1), archived: false, downloads: 5, rating: 1, reviewCount: 1, updated: iso(1), alreadyHave: null, note: `n${bidi}ote | x`, score: 1,
    };
    const md = renderMarkdown({ generatedAt: new Date(NOW).toISOString(), params: {}, sources: [], requests: { used: 0, budget: 0 }, authenticated: false, candidates: [hostile], excluded: [], notes: [], totals: { seen: 1, considered: 1 } });
    expect(md).not.toMatch(/<(img|script)/i);
    expect(md).not.toMatch(/\]\(\s*(javascript|data):/i);
    expect(md).not.toContain(bidi);
    const row = md.split("\n").find((l) => l.includes("evil.theme"))!;
    // 'a | b' inside a cell would add columns: the row has as many unescaped pipes as the header.
    const pipes = (s: string) => (s.match(/(^|[^\\])\|/g) ?? []).length;
    const header = md.split("\n").find((l) => l.startsWith("| Name"))!;
    expect(pipes(row)).toBe(pipes(header));
  });
});

// ---------------------------------------------------------------- repository and output path

describe("parseRepoUrl", () => {
  it("accepts the shapes extensions publish for a GitHub repository", () => {
    for (const raw of ["https://github.com/folke/tokyonight.nvim", "https://github.com/folke/tokyonight.nvim.git", "git+https://github.com/folke/tokyonight.nvim.git", "github.com/folke/tokyonight.nvim", "https://www.github.com/folke/tokyonight.nvim/tree/main/extras", "git://github.com/folke/tokyonight.nvim.git", "http://github.com/folke/tokyonight.nvim"]) {
      expect(parseRepoUrl(raw), raw).toEqual({ owner: "folke", repo: "tokyonight.nvim", url: "https://github.com/folke/tokyonight.nvim" });
    }
  });

  it("refuses anything that is not a plain owner/repo on github.com", () => {
    for (const raw of ["", "https://gitlab.com/a/b", "https://github.com.evil.example/a/b", "https://github.com/a", "https://github.com/../etc", "https://github.com/a/b%2f..", "javascript:alert(1)", "https://evil.example/github.com/a/b", "https://github.com/a b/c", "https://github.com/-/x?y"]) {
      expect(parseRepoUrl(raw), raw).toBeNull();
    }
    expect(parseRepoUrl(undefined)).toBeNull();
  });
});

describe("isAllowedOutDir", () => {
  const root = "/work/repo";
  it("allows the ignored .claude folder and places outside the repository", () => {
    expect(isAllowedOutDir(root, "/work/repo/.claude/find-themes")).toBe(true);
    expect(isAllowedOutDir(root, "/elsewhere/reports")).toBe(true);
  });
  it("refuses the tracked tree, however the path is spelled", () => {
    expect(isAllowedOutDir(root, "/work/repo")).toBe(false);
    expect(isAllowedOutDir(root, "/work/repo/docs")).toBe(false);
    expect(isAllowedOutDir(root, "/work/repo/.claude/../src")).toBe(false);
    expect(isAllowedOutDir(root, "/work/repo/.claudex")).toBe(false);
  });
});

describe("isColourThemeCandidate", () => {
  it("leaves out icon packs and fonts, which are not colour themes", () => {
    expect(isColourThemeCandidate({ displayName: "Material Icon Theme", name: "material-icon-theme", description: "Material Design icons for files" })).toBe(false);
    expect(isColourThemeCandidate({ displayName: "vscode-icons", name: "vscode-icons", description: "Icons for Visual Studio Code" })).toBe(false);
    expect(isColourThemeCandidate({ displayName: "Some Pack", name: "pack", description: "A file icon theme" })).toBe(false);
    expect(isColourThemeCandidate({ displayName: "Fira Code Font", name: "fira", description: "A programming font with ligatures" })).toBe(false);
    expect(isColourThemeCandidate({ displayName: "Moonfall", name: "moonfall", description: "A dark colour theme" })).toBe(true);
    expect(isColourThemeCandidate({ displayName: "Iconic Night", name: "iconic-night", description: "Dark theme" })).toBe(true);
  });
});

// ---------------------------------------------------------------- the run, offline and rate-limited

const search = (items: object[]) => ({ offset: 0, totalSize: items.length, extensions: items });
const entry = (ns: string, name: string, over: object = {}) => ({
  namespace: ns, name, displayName: name, description: "A colour theme", downloadCount: 1000, averageRating: 4.5, reviewCount: 20, timestamp: iso(10), version: "1.0.0",
  url: `https://open-vsx.org/api/${ns}/${name}`, files: {}, verified: true, ...over,
});
const FIXTURE: Fixture = {
  openvsx: {
    search: {
      downloadCount: search([
        entry("kai", "moonfall", { displayName: "Moonfall", downloadCount: 900_000 }),
        entry("cat", "catppuccin-vsc", { displayName: "Catppuccin for VSCode", downloadCount: 5_000_000 }),
        entry("nol", "nolicence", { displayName: "No Licence Dark", downloadCount: 400_000 }),
        entry("gnu", "copyleft", { displayName: "Copyleft Light", downloadCount: 300_000 }),
        entry("ico", "icons", { displayName: "Fancy Icon Theme", downloadCount: 8_000_000 }),
        entry("tiny", "tiny", { displayName: "Tiny", downloadCount: 12 }),
        entry("bold", "x", { displayName: "<b>bold</b>", downloadCount: 250_000 }),
        entry("../evil", "y", { displayName: "Evil Path", downloadCount: 50_000 }),
      ]),
      rating: search([
        entry("kai", "moonfall", { displayName: "Moonfall", downloadCount: 900_000 }),
        entry("fresh", "fresh", { displayName: "Fresh Dusk", downloadCount: 90_000, timestamp: iso(3) }),
      ]),
    },
    extensions: {
      "kai/moonfall": { namespace: "kai", name: "moonfall", repository: "https://github.com/kai/moonfall.git", categories: ["Themes"], license: "MIT" },
      "nol/nolicence": { namespace: "nol", name: "nolicence", repository: "https://github.com/nol/nolicence", categories: ["Themes"] },
      "gnu/copyleft": { namespace: "gnu", name: "copyleft", repository: "https://github.com/gnu/copyleft", categories: ["Themes"] },
      "fresh/fresh": { namespace: "fresh", name: "fresh", repository: "https://gitlab.com/fresh/fresh", categories: ["Themes"] },
      "bold/x": { namespace: "bold", name: "x", repository: "javascript:alert(1)", categories: ["Themes"] },
    },
  },
  github: {
    "kai/moonfall": { license: { spdx_id: "MIT" }, stargazers_count: 4200, pushed_at: iso(5), archived: false },
    "nol/nolicence": { license: null, stargazers_count: 9000, pushed_at: iso(5), archived: false },
    "gnu/copyleft": { license: { spdx_id: "GPL-3.0" }, stargazers_count: 77, pushed_at: iso(400), archived: true },
  },
};

const known = FAMILIES.map((f) => ({ id: f.id, name: f.name, variants: f.variants.map((v) => ({ id: v.id, label: v.label })) }));
const baseOptions = { known, now: NOW, budget: 40, minDownloads: 10_000, lookups: 10, searchSize: 40, ratingSize: 20 };

describe("offline mode", () => {
  it("reads a fixture and never touches the network", async () => {
    const boom = vi.fn(() => { throw new Error("network used"); });
    vi.stubGlobal("fetch", boom);
    const client = createClient({ fetchImpl: offlineFetch(FIXTURE), userAgent: "t", sleep: async () => {}, budget: 40 });
    const result = await findThemes({ ...baseOptions, client });
    expect(boom).not.toHaveBeenCalled();
    expect(result.authenticated).toBe(false);

    const byId = new Map(result.candidates.map((c) => [c.id, c]));
    // The icon pack and the tiny one are left out; they are listed as excluded, with a reason.
    expect(byId.has("ico.icons")).toBe(false);
    expect(byId.has("tiny.tiny")).toBe(false);
    expect(result.excluded.map((x) => x.id).sort()).toEqual(["ico.icons", "tiny.tiny"]);
    expect(result.excluded.every((x) => x.reason.length > 0)).toBe(true);

    expect(byId.get("kai.moonfall")).toMatchObject({ licenceSpdx: "MIT", licenceStatus: "permissive", stars: 4200, archived: false, repositoryUrl: "https://github.com/kai/moonfall", alreadyHave: null });
    expect(byId.get("nol.nolicence")).toMatchObject({ licenceSpdx: null, licenceStatus: "unclear" });
    expect(byId.get("gnu.copyleft")).toMatchObject({ licenceStatus: "copyleft", archived: true });
    expect(byId.get("cat.catppuccin-vsc")).toMatchObject({ alreadyHave: "catppuccin", note: expect.stringContaining("already") });
    // A repository that is not on GitHub is never guessed at: unclear, with the reason in the note.
    expect(byId.get("fresh.fresh")).toMatchObject({ licenceStatus: "unclear", repositoryUrl: "https://gitlab.com/fresh/fresh", repository: null, note: expect.stringContaining("not on GitHub") });
    // A hostile repository field is dropped, not followed.
    expect(byId.get("bold.x")).toMatchObject({ repositoryUrl: null, licenceStatus: "unclear" });
    // A namespace that is not a plain name is never put into a request.
    expect(byId.get("../evil.y")).toMatchObject({ licenceStatus: "unclear", note: expect.stringContaining("not looked up") });
    // A theme the app already has is not looked up (no GitHub call is spent on it).
    expect(byId.get("cat.catppuccin-vsc")!.licenceSpdx).toBeNull();

    // The candidate that merges both searches appears once, and the order starts with the usable one.
    expect(result.candidates.filter((c) => c.id === "kai.moonfall")).toHaveLength(1);
    expect(reportOrder(result.candidates)[0].id).toBe("kai.moonfall");
  });

  it("uses a small, fixed number of requests and says how many", async () => {
    const client = createClient({ fetchImpl: offlineFetch(FIXTURE), userAgent: "t", sleep: async () => {}, budget: 40 });
    const result = await findThemes({ ...baseOptions, client });
    // 2 searches; extension metadata for 5 lookups; GitHub only for the 3 with a GitHub repository.
    expect(result.requests.used).toBeLessThanOrEqual(40);
    expect(result.requests.used).toBe(client.used());
    expect(result.requests.used).toBe(2 + 5 + 3);
  });

  it("stops looking things up when the budget runs out, and marks the rest as not checked", async () => {
    const client = createClient({ fetchImpl: offlineFetch(FIXTURE), userAgent: "t", sleep: async () => {}, budget: 5 });
    const result = await findThemes({ ...baseOptions, budget: 5, client });
    expect(result.requests.used).toBeLessThanOrEqual(5);
    expect(result.notes.join(" ")).toMatch(/budget/i);
    const unchecked = result.candidates.filter((c) => c.note.includes("not checked"));
    expect(unchecked.length).toBeGreaterThan(0);
    expect(unchecked.every((c) => c.licenceStatus === "unclear")).toBe(true);
  });

  it("renders a report that names the sources, the counts and the status words", async () => {
    const client = createClient({ fetchImpl: offlineFetch(FIXTURE), userAgent: "t", sleep: async () => {}, budget: 40 });
    const result = await findThemes({ ...baseOptions, client });
    const md = renderMarkdown(result);
    expect(md).toContain(STATUS_TEXT.permissive);
    expect(md).toContain("already in ExecFlow");
    expect(md).toContain("Visual Studio Marketplace");
    expect(md).toMatch(/only suggests/i);
    expect(md).not.toMatch(/<(img|script)/i);
    expect(JSON.stringify(result)).not.toMatch(/ghp_|Bearer/);
  });
});

describe("client", () => {
  const ok = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });

  it("sends a generic User-Agent and no personal details, and a token only to GitHub", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), headers: new Headers(init?.headers) });
      return ok({});
    }) as unknown as typeof fetch;
    const client = createClient({ fetchImpl, userAgent: "execflow-find-themes", token: FAKE_TOKEN, sleep: async () => {}, budget: 10 });
    await client.getJson("https://open-vsx.org/api/-/search?size=1");
    await client.getJson("https://api.github.com/repos/a/b");
    expect(seen[0].headers.get("user-agent")).toBe("execflow-find-themes");
    expect(seen[0].headers.get("authorization")).toBeNull();
    expect(seen[1].headers.get("authorization")).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(seen[1].headers.get("x-github-api-version")).toBeTruthy();
  });

  it("refuses any host it was not built for", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = createClient({ fetchImpl, userAgent: "t", token: FAKE_TOKEN, sleep: async () => {}, budget: 10 });
    for (const url of ["https://evil.example/x", "http://open-vsx.org/api/-/search", "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", "https://api.github.com.evil.example/repos/a/b"]) {
      await expect(client.getJson(url), url).rejects.toThrow(/not allowed/i);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("gives every request a timeout signal", async () => {
    let signal: AbortSignal | null | undefined;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => { signal = init?.signal; return ok({}); }) as unknown as typeof fetch;
    await createClient({ fetchImpl, userAgent: "t", sleep: async () => {}, budget: 3 }).getJson("https://open-vsx.org/api/-/search");
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("stops with a clear error on 429 and on 403, naming when to retry, and does not retry", async () => {
    for (const status of [429, 403]) {
      const fetchImpl = vi.fn(async () => new Response("{}", { status, headers: { "retry-after": "120", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(NOW / 1000) + 600) } })) as unknown as typeof fetch;
      const client = createClient({ fetchImpl, userAgent: "t", sleep: async () => {}, budget: 10, now: () => NOW });
      const err = await client.getJson("https://api.github.com/repos/a/b").catch((e) => e);
      expect(err, String(status)).toBeInstanceOf(RateLimitError);
      expect((err as RateLimitError).status).toBe(status);
      expect((err as Error).message).toMatch(/api\.github\.com/);
      expect((err as Error).message).toMatch(/120 s|2 min/);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("stops before the next request when the last answer said nothing was left", async () => {
    const fetchImpl = vi.fn(async () => ok({}, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(NOW / 1000) + 90) })) as unknown as typeof fetch;
    const client = createClient({ fetchImpl, userAgent: "t", sleep: async () => {}, budget: 10, now: () => NOW });
    await client.getJson("https://api.github.com/repos/a/b");
    await expect(client.getJson("https://api.github.com/repos/a/c")).rejects.toBeInstanceOf(RateLimitError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // Another host's allowance is separate.
    await expect(client.getJson("https://open-vsx.org/api/-/search")).resolves.toEqual({});
  });

  it("enforces the request budget itself, and waits between requests", async () => {
    const sleeps: number[] = [];
    const fetchImpl = vi.fn(async () => ok({})) as unknown as typeof fetch;
    const client = createClient({ fetchImpl, userAgent: "t", sleep: async (ms) => { sleeps.push(ms); }, budget: 2, gapMs: 500 });
    await client.getJson("https://open-vsx.org/api/-/search");
    await client.getJson("https://open-vsx.org/api/-/search");
    await expect(client.getJson("https://open-vsx.org/api/-/search")).rejects.toThrow(/budget/i);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([500]);
  });

  it("reads at most a capped amount of a response and rejects a body that is not JSON", async () => {
    const big = vi.fn(async () => new Response("x".repeat(3_000_000), { status: 200 })) as unknown as typeof fetch;
    await expect(createClient({ fetchImpl: big, userAgent: "t", sleep: async () => {}, budget: 2, maxBytes: 1_000_000 }).getJson("https://open-vsx.org/a")).rejects.toThrow(/too large/i);
    const notJson = vi.fn(async () => new Response("<html>nope</html>", { status: 200 })) as unknown as typeof fetch;
    await expect(createClient({ fetchImpl: notJson, userAgent: "t", sleep: async () => {}, budget: 2 }).getJson("https://open-vsx.org/a")).rejects.toThrow(/not JSON/i);
  });

  it("a rate limit during a run is an error, not a result", async () => {
    let calls = 0;
    const fetchImpl = (async (url: string | URL | Request) => {
      calls++;
      if (String(url).includes("api.github.com")) return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      return offlineFetch(FIXTURE)(url);
    }) as unknown as typeof fetch;
    const client = createClient({ fetchImpl, userAgent: "t", sleep: async () => {}, budget: 40 });
    await expect(findThemes({ ...baseOptions, client })).rejects.toBeInstanceOf(RateLimitError);
    // 2 searches + one extension lookup + the one refused GitHub call, and nothing after.
    expect(calls).toBe(4);
  });
});
