// The About page (0.7.0, brief .claude/tasks/v07-about.md; hero redesigned 2026-11-04, option A):
// served at /about as its own entry; the first viewport says what ExecFlow is, for whom, and offers
// "Open the editor", over the editor window (code beside its flowchart, markup, no script); the
// changelog lists every release; light and dark, 320 px, keyboard and axe; and the editor's first
// visit loads nothing of it.
import { AxeBuilder } from "./helpers";
import type { TestInfo } from "@playwright/test";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGELOG } from "../src/about/changelog";
import { BUILT_IN, themePalette } from "../src/theme/themes";
import { OPEN_RELEASES, olderLabel, olderRange } from "../src/about/timeline";
import { expect, hierarchyShots, openIn, test, tolerating } from "./helpers";
import { contrast } from "./pixels";

/**
 * Waits until the section holding `selector` has arrived (its reveal slide starts when it scrolls into
 * view) and the page's time-based motion has finished, so a box is measured at rest. Mid-slide its top
 * and bottom sit at fractional offsets far down the page, and a 44 px row measured 43.999755859375 (CI,
 * Chromium, 2026-11-16). Scroll-driven and endless animations never finish, so they are left out.
 */
async function settled(page: import("@playwright/test").Page, selector: string) {
  await expect
    .poll(() =>
      page.evaluate((selector) => {
        const section = document.querySelector(selector)!.closest("section")!;
        return !section.classList.contains("will-reveal") || section.classList.contains("is-in");
      }, selector),
    )
    .toBe(true);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

function shotsDir(info: TestInfo): string {
  const dir = process.env.ABOUT_SHOTS ? join(process.env.ABOUT_SHOTS, info.project.name) : info.outputPath();
  mkdirSync(dir, { recursive: true });
  return dir;
}

test.describe("the About page", () => {
  test.use({ serviceWorkers: "block" });

  for (const vp of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "phone", width: 390, height: 844 },
  ]) {
    for (const scheme of ["light", "dark"] as const) {
      // Living Graph (redesign 9, 2026-11-17): the headline beside the stage, where the program's code
      // folds into its flowchart and runs. Measured at rest (reduced motion: the run's final state), so
      // axe and the shots read the finished chart; the motion has its own tests below.
      test(`${vp.name} ${scheme}: the first viewport answers what, who and what next; axe clean; no sideways scroll`, async ({ page }, info) => {
        await page.setViewportSize(vp);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await openIn(page, "/about", scheme);
        await expect(page).toHaveTitle("About ExecFlow: run Python, C and C++ in your browser");
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        const h1 = page.getByRole("heading", { level: 1 });
        await expect(h1).toBeInViewport();
        // The headline names the languages and what the editor does with them (SEO review minor 2, 2026-10-29).
        await expect(h1).toHaveAccessibleName("Your Python, C or C++ becomes a flowchart. Then it runs.");
        await expect(page.locator(".about-lede")).toBeInViewport();
        // The lede keeps its own space from the headline (under it at every width).
        const gap = await page.evaluate(() => {
          const l = document.querySelector(".about-lede")!.getBoundingClientRect();
          const h = document.querySelector("h1")!.getBoundingClientRect();
          return Math.max(l.top - h.bottom, l.left - h.right);
        });
        expect(gap).toBeGreaterThanOrEqual(16);
        // One filled action on the first screen: the hero's Open the editor, in the page's one accent
        // (the bar's Open the editor and the stage's controls are outlined).
        const open = page.locator(".about-hero").getByRole("link", { name: "Open the editor" });
        await expect(open).toBeInViewport();
        await expect(open).toHaveAttribute("href", "/");
        const filled = await page.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.color = "var(--lg-pulse)";
          document.body.append(probe);
          const accent = getComputedStyle(probe).color;
          probe.remove();
          return [...document.querySelectorAll<HTMLElement>("a, button")]
            .filter((b) => {
              const r = b.getBoundingClientRect();
              return r.width > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(b).backgroundColor === accent;
            })
            .map((b) => b.textContent?.trim());
        });
        expect(filled, "accent-filled actions in the first viewport").toEqual([expect.stringMatching(/^Open the editor/)]);
        // The stage starts in the first screen: the program's code, its chart, and the run controls.
        const stage = page.locator("#lg-stage");
        await expect(stage).toBeInViewport();
        await expect(stage.locator("#lg-graph")).toHaveAccessibleName("Flowchart of the sample program");
        await expect(stage.locator("#lg-graph .nd")).toHaveCount(7);
        await expect(stage.locator("#lg-code li")).toHaveCount(5);
        await expect(stage.getByRole("tablist", { name: "Language of the sample program" })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
        const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(axe.violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
        const dir = shotsDir(info);
        await page.screenshot({ path: join(dir, `about-${vp.name}-${scheme}.png`), animations: "disabled" });
        await page.screenshot({ path: join(dir, `about-${vp.name}-${scheme}-full.png`), fullPage: true, animations: "disabled" });
        if (vp.name === "desktop") await hierarchyShots(page, join(dir, `about-${scheme}`));
      });
    }
  }

  for (const [saved, device] of [
    ["dark", "light"],
    ["light", "dark"],
  ] as const) {
    test.describe(() => {
    // The picture first starts on the device's source; page.ts shot() then switches it to the saved
    // theme's, and Firefox aborts the fetch it had started (measured 2026-10-29, 1 run in 6). That
    // cancel of the device's picture is the switch itself, so it alone is excused, here only; the
    // saved theme's picture must still load (asserted below).
    test.use(tolerating(new RegExp(`^request failed: http://127\\.0\\.0\\.1:\\d+/media/about-flowchart-${device}\\.[0-9a-f]+\\.(avif|webp) NS_BINDING_ABORTED$`)));
    test(`a saved ${saved} theme on a ${device} device shows the ${saved} flowchart screenshot`, async ({ page }) => {
      await page.goto("/about");
      // A fixed theme (Signal Dark or Signal Light), not "match device": theme-boot.js paints it whatever the device says.
      await page.evaluate((scheme) => localStorage.setItem("codeeditor:theme-paint", JSON.stringify({ system: false, scheme, palette: "signal", colors: null })), saved);
      await openIn(page, "/about", device);
      await expect(page.locator("html")).toHaveAttribute("data-theme", saved);
      const shot = page.locator(".about-shot img");
      await shot.scrollIntoViewIfNeeded();
      await expect.poll(() => shot.evaluate((i: HTMLImageElement) => (i.complete ? i.currentSrc : ""))).toContain(`/media/about-flowchart-${saved}.`);
      expect(await shot.evaluate((i: HTMLImageElement) => i.naturalWidth), "the saved theme's picture decoded").toBeGreaterThan(0);
    });
    });
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: each picture offers AVIF first with a WebP fallback, and the browser loads an image`, async ({ page }, info) => {
      await openIn(page, "/about", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      for (const [picture, base] of [[".about-shot picture", `about-flowchart-${scheme}`]] as const) {
        const img = page.locator(`${picture} > img`);
        // The fallback and the reserved size stay on the <img>.
        await expect(img).toHaveAttribute("src", /\/media\/[a-z-]+\.[0-9a-f]{8}\.webp$/);
        expect(Number(await img.getAttribute("width"))).toBeGreaterThan(0);
        expect(Number(await img.getAttribute("height"))).toBeGreaterThan(0);
        // The first source that fits this page's theme is the AVIF one.
        const offered = await page.locator(picture).evaluate((p) =>
          [...p.querySelectorAll("source")].filter((s) => !s.media || matchMedia(s.media).matches).map((s) => ({ type: s.type, srcset: s.srcset })),
        );
        expect(offered[0]?.type, `${picture}: AVIF first`).toBe("image/avif");
        expect(offered[0]?.srcset).toMatch(new RegExp(`^/media/${base}\\.[0-9a-f]{8}\\.avif$`));
        // The file is there, an AVIF (ISO BMFF "ftyp" box, brand "avif"), served as one.
        const res = await page.request.get(offered[0]!.srcset);
        expect(res.status(), offered[0]!.srcset).toBe(200);
        expect(res.headers()["content-type"]).toBe("image/avif");
        expect((await res.body()).subarray(4, 12).toString("latin1")).toBe("ftypavif");
        // And the browser really shows a picture (a broken AVIF never falls back to the WebP).
        await img.scrollIntoViewIfNeeded();
        await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), { timeout: 15_000 }).toBe(true);
        const src = await img.evaluate((i: HTMLImageElement) => i.currentSrc);
        expect(src, `${picture}: the theme's picture`).toContain(`/media/${base}.`);
        // An engine that decodes this AVIF shows it; one that can't (Playwright's WebKit on Windows,
        // measured 2026-10-31) skips the source by its type and shows the WebP instead.
        const decodes = await page.evaluate(async (url) => {
          const probe = new Image();
          probe.src = url;
          return probe.decode().then(() => probe.naturalWidth > 0, () => false);
        }, offered[0]!.srcset);
        expect(src, `${picture}: ${decodes ? "the AVIF" : "the WebP fallback"} was picked`).toMatch(decodes ? /\.avif$/ : /\.webp$/);
        if (info.project.name !== "webkit") expect(decodes, `${info.project.name} decodes AVIF`).toBe(true);
      }
    });
  }

  test("320 px: nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/about");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  });

  test("What's new is a timeline of every release, newest first, the latest 3 open, the build's version marked Current", async ({ page }) => {
    await page.goto("/about#changelog");
    const releases = page.locator("#changelog .release");
    // Every release is in the page (find-in-page, screen readers' lists), the older ones folded.
    await expect(releases).toHaveCount(CHANGELOG.length);
    await expect(page.locator("#changelog")).toBeInViewport();
    expect(await releases.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.version))).toEqual(CHANGELOG.map((r) => r.version));
    for (const [n, r] of CHANGELOG.entries()) {
      const item = releases.nth(n);
      // The title is the release's heading (an h3 under the section's h2); its version and date sit
      // beside it. By class, not role: the folded ones are hidden, and roles skip hidden elements.
      const title = item.locator(".release-title");
      await expect(title).toHaveText(r.title);
      expect(await title.evaluate((h) => h.tagName)).toBe("H3");
      await expect(item.locator(".release-version")).toHaveText(r.version);
      await expect(item.locator("time")).toHaveAttribute("datetime", r.date);
      if (n < 3) await expect(item).toBeVisible();
      else await expect(item).toBeHidden();
    }
    // The version shown is the build's, and that release (only) says Current, in words.
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    await expect(page.locator("[data-app-version]")).toHaveText(pkg.version);
    await expect(page.locator('#changelog .release[data-current="true"]')).toHaveCount(1);
    await expect(page.locator('#changelog .release[data-current="true"]')).toHaveAttribute("data-version", pkg.version);
    await expect(page.locator('#changelog .release[data-current="true"] .release-badge')).toHaveText("Current");
    await expect(page.locator("#changelog .release-badge")).toHaveCount(1);
    await expect(page.locator("[data-release-count]")).toHaveText(String(CHANGELOG.length));
    await expect(page.locator("[data-first-date]")).toHaveText("18 October 2026");
  });

  test("a release's changes: a tag column (glyph, word and a hue per kind) in Added, Changed, Fixed order, folded after 6", async ({ page }) => {
    await page.goto("/about#changelog");
    const r = CHANGELOG.find((x) => x.items.length > 6)!;
    // A release past the first OPEN_RELEASES waits in the older fold: open it first.
    if (CHANGELOG.indexOf(r) >= OPEN_RELEASES) await page.locator("#changelog .release-older-toggle").click();
    const release = page.locator(`#changelog .release[data-version="${r.version}"]`);
    const ordered = ["added", "changed", "fixed"].flatMap((k) => r.items.filter((i) => i.kind === k));
    const rows = release.locator(".release-item");
    await expect(rows).toHaveCount(r.items.length);
    expect(await release.locator(".release-tag").evaluateAll((els) => els.map((e) => e.textContent))).toEqual(ordered.map((i) => i.kind[0].toUpperCase() + i.kind.slice(1)));
    expect(await release.locator(".release-text").evaluateAll((els) => els.map((e) => e.textContent))).toEqual(ordered.map((i) => i.text));
    await expect(release.locator(".release-sum")).toHaveText(
      (["added", "changed", "fixed"] as const)
        .map((k) => [k, r.items.filter((i) => i.kind === k).length] as const)
        .filter(([, n]) => n)
        .map(([k, n]) => `${n} ${k}`)
        .join(", "),
    );
    // Every tag has its glyph, and the kinds differ by glyph and word, never by colour alone: the word
    // keeps the text colour; the hue (glyph, tint, ring) is one per kind, a different one each.
    await expect(release.locator(".release-tag svg")).toHaveCount(r.items.length);
    const looks = await release.locator(".release-tag").evaluateAll((els) =>
      els.map((e) => ({ kind: (e as HTMLElement).dataset.kind!, word: getComputedStyle(e).color, hue: `${getComputedStyle(e.querySelector("svg")!).color} ${getComputedStyle(e).backgroundColor}` })),
    );
    expect(new Set(looks.map((l) => l.word)).size, "one word colour").toBe(1);
    const hueOf = new Map<string, Set<string>>();
    for (const l of looks) hueOf.set(l.kind, (hueOf.get(l.kind) ?? new Set()).add(l.hue));
    for (const [kind, hues] of hueOf) expect(hues.size, `one look for ${kind}`).toBe(1);
    const hues = [...hueOf.values()].map((s) => [...s][0]);
    expect(new Set(hues).size, "each kind its own hue").toBe(hues.length);
    // The first 6 show; one button names how many more, and controls the list it opens.
    const more = release.locator(".release-more");
    await expect(more).toHaveText(`Show all ${r.items.length} changes (${r.items.length - 6} more)`);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    const list = page.locator(`#${await more.getAttribute("aria-controls")}`);
    await expect(list).toHaveClass(/release-items/);
    await expect(rows.nth(5)).toBeVisible();
    await expect(rows.nth(6)).toBeHidden();
    await more.focus();
    await page.keyboard.press("Space");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(rows.last()).toBeVisible();
    await expect(more).toHaveText("Show fewer changes");
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(rows.nth(6)).toBeHidden();
    // Short releases have no such button.
    await expect(page.locator(`#changelog .release[data-version="${CHANGELOG.find((x) => x.items.length <= 6)!.version}"] .release-more`)).toHaveCount(0);
  });

  test("the older releases wait behind one button that names how many and their range; it opens by keyboard", async ({ page }) => {
    await page.goto("/about#changelog");
    const toggle = page.locator("#changelog .release-older-toggle");
    const older = CHANGELOG.slice(3);
    // The words' format is unit-tested (timeline.test.ts); here, that the button carries them.
    await expect(toggle).toHaveAccessibleName(`${olderLabel(older.length)} ${olderRange(older)}`);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const list = page.locator(`#${await toggle.getAttribute("aria-controls")}`);
    await expect(list).toBeHidden();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(list).toBeVisible();
    await expect(list.locator(".release")).toHaveCount(older.length);
    await expect(list.locator(".release").last()).toBeVisible();
    await expect(toggle.locator(".release-older-label")).toHaveText("Hide older releases");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(list).toBeHidden();
  });

  test("from 1080 px a release index lists every version, the current one marked; a link to an older release opens it and moves focus to its title", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/about#changelog");
    const index = page.getByRole("navigation", { name: "Releases" });
    await expect(index).toBeVisible();
    const links = index.getByRole("link");
    await expect(links).toHaveCount(CHANGELOG.length);
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    const current = index.locator('a[aria-current="true"]');
    await expect(current).toHaveCount(1);
    await expect(current).toContainText(pkg.version);
    await expect(current).toContainText("(current version)");
    const target = CHANGELOG.find((r) => r.version === "0.4.0")!;
    const link = index.getByRole("link", { name: new RegExp(`^${target.version.replaceAll(".", "\\.")} `) });
    await expect(link).toHaveAttribute("href", "#v0-4-0");
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#changelog .release-older-toggle")).toHaveAttribute("aria-expanded", "true");
    const title = page.locator("#v0-4-0");
    await expect(title).toBeFocused();
    await expect(title).toHaveText(target.title);
    await expect(title).toBeInViewport();
    expect(new URL(page.url()).hash).toBe("#v0-4-0");
    // Narrower, the index goes (the timeline alone).
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(index).toBeHidden();
  });

  test("Ctrl, Cmd, Shift and Alt clicks on the release index are left to the browser (new tab, window); a plain click is the page's", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/about#changelog");
    const index = page.getByRole("navigation", { name: "Releases" });
    await expect(index.getByRole("link").first()).toBeVisible();
    const prevented = await page.evaluate(() => {
      const link = document.querySelector<HTMLAnchorElement>('.release-index a[href="#v0-4-0"]')!;
      const out: Record<string, boolean> = {};
      for (const key of ["ctrlKey", "metaKey", "shiftKey", "altKey", "plain"]) {
        let seen = false;
        // Runs after the index's own listener; it records what that listener did, then keeps the
        // click from going anywhere (no new tab in the test).
        const record = (e: Event): void => {
          seen = e.defaultPrevented;
          e.preventDefault();
        };
        addEventListener("click", record, { once: true });
        link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, [key]: true }));
        out[key] = seen;
      }
      return out;
    });
    expect(prevented).toEqual({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, plain: true });
  });

  test("a deep link to an older release opens the fold, shows its title and moves focus there; so does a hash change after load", async ({ page }) => {
    await page.goto("/about#v0-2-0");
    const toggle = page.locator("#changelog .release-older-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#v0-2-0")).toBeInViewport();
    await expect(page.locator("#v0-2-0")).toBeFocused();
    // After load: fold it again, then change the hash in the page.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.evaluate(() => {
      location.hash = "#v0-3-0";
    });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const title = page.locator("#v0-3-0");
    await expect(title).toBeInViewport();
    await expect(title).toBeFocused();
  });

  test("the current release has a moving border and a beaconing node only when motion is welcome; the content stays on top, and the tags move, never fade", async ({ page }) => {
    const current = page.locator('#changelog .release[data-current="true"]');
    const look = () =>
      current.evaluate((e) => {
        const edge = e.querySelector(".release-edge");
        const tag = e.querySelector(".release-tag")!;
        const title = e.querySelector(".release-title")!.getBoundingClientRect();
        return {
          edges: document.querySelectorAll("#changelog .release-edge").length,
          hidden: edge?.getAttribute("aria-hidden"),
          light: edge ? getComputedStyle(edge, "::before").backgroundImage.includes("conic-gradient") : false,
          turn: edge ? getComputedStyle(edge, "::before").animationName : "",
          pulse: getComputedStyle(e.querySelector(".release-node")!, "::after").animationName,
          // The title is what a click there reaches: the edge layer is under the content.
          onTop: e.querySelector(".release-title")!.contains(document.elementFromPoint(title.left + 20, title.top + title.height / 2)),
          tagKeyframes: [...document.getAnimations()].filter((a) => a.effect && (a.effect as KeyframeEffect).target === tag).map((a) => JSON.stringify((a.effect as KeyframeEffect).getKeyframes().map((k) => k.opacity ?? null))),
        };
      });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/about#changelog");
    await current.scrollIntoViewIfNeeded();
    const on = await look();
    expect(on.edges, "only the current release has the edge").toBe(1);
    expect(on.hidden).toBe("true");
    expect(on.light, "a conic light").toBe(true);
    expect(on.turn).toBe("release-edge-turn");
    expect(on.pulse).toBe("release-node-pulse");
    expect(on.onTop).toBe(true);
    // Scroll-driven tags (where the browser has them) animate transform only: no opacity keyframe.
    for (const k of on.tagKeyframes) expect(k, "no opacity in a tag's entrance").not.toMatch(/\d/);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    const off = await look();
    expect(off.turn, "the light rests with reduced motion").toBe("none");
    expect(off.light, "and still lights the edge").toBe(true);
    expect(off.pulse, "no beacon with reduced motion").toBe("none");
  });

  // 2026-11-05, owner picked "Refine, keep the beacon": a crisp node, a thinner and slower beacon, the
  // line in the accent from the current release to the next, fading at both ends.
  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: the current release's node is crisp, its beacon thin and slow, and the line leads from it in the accent, fading at the ends`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await openIn(page, "/about#changelog", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      const look = await page.evaluate(() => {
        const rgbOf = (v: string) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${v})`;
          document.body.append(probe);
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        };
        const current = document.querySelector('#changelog .release[data-current="true"]')!;
        const node = current.querySelector(".release-node")!;
        const releases = [...document.querySelectorAll<HTMLElement>("#changelog .release")].filter((r) => r.offsetParent !== null);
        const last = releases[releases.length - 1]!;
        const after = getComputedStyle(node, "::after");
        return {
          action: rgbOf("--action"),
          fill: getComputedStyle(node).backgroundColor,
          shadow: getComputedStyle(node).boxShadow,
          ring: ((s) => `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} offset ${s.outlineOffset}`)(getComputedStyle(node)),
          beaconWidth: after.boxShadow,
          beaconSeconds: parseFloat(after.animationDuration),
          currentLine: getComputedStyle(current.querySelector(".release-axis")!, "::before").backgroundImage,
          lastLine: getComputedStyle(last.querySelector(".release-axis")!, "::before").backgroundImage,
          lastIsCurrent: last === current,
        };
      });
      expect(look.fill).toBe(look.action);
      // One solid ring with a see-through gap (an outline and its offset): a gap painted in the page's
      // ground showed as a dark halo on the current release's tinted card.
      expect(look.ring).toBe(`solid 2px ${look.action} offset 2px`);
      expect(look.shadow).toBe("none");
      expect(look.beaconWidth).toMatch(/ 0px 0px 0px 1\.5px$/);
      expect(look.beaconSeconds).toBeGreaterThanOrEqual(3);
      expect(look.currentLine, "the accent leads from the current release").toMatch(new RegExp(`^linear-gradient\\(${look.action.replace(/[()]/g, "\\$&")}`));
      if (!look.lastIsCurrent) expect(look.lastLine, "the line fades out under the last release shown").toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    });
  }

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: with every fold open, What's new is axe clean; on a phone its buttons are 44 px and nothing scrolls sideways`, async ({ page }) => {
      await openIn(page, "/about#changelog", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      // The older releases' button and one per long release (else this would pass with nothing to open).
      const folds = 1 + CHANGELOG.filter((r) => r.items.length > 6).length;
      await expect(page.locator("#changelog button[aria-expanded][aria-controls]")).toHaveCount(folds);
      // The older releases first: their own "Show all" buttons show only once that fold is open.
      await page.locator("#changelog .release-older-toggle").click();
      // One at a time (an opened button leaves this selector, so indexes would shift).
      const closed = page.locator('#changelog button[aria-expanded="false"]');
      for (let n = folds - 1; n > 0; n--) {
        await closed.first().click();
        await expect(closed).toHaveCount(n - 1);
      }
      const axe = await new AxeBuilder({ page }).include("#changelog").withTags(AXE_TAGS).analyze();
      expect(axe.violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
      // axe checks the words; each kind's glyph is a graphic that carries meaning: 3:1 on its tint.
      const glyphs = await page.locator("#changelog .release-tag").evaluateAll((els) => {
        // Computed colours come as rgb(...) or, from color-mix, color(srgb r g b) with 0-1 channels.
        const rgb = (c: string) => {
          const n = c.match(/[\d.]+/g)!.map(Number);
          return (c.startsWith("color(") ? n.slice(0, 3).map((v) => Math.round(v * 255)) : n.slice(0, 3)) as [number, number, number];
        };
        const seen = new Map<string, { glyph: [number, number, number]; ground: [number, number, number] }>();
        for (const e of els) seen.set((e as HTMLElement).dataset.kind!, { glyph: rgb(getComputedStyle(e.querySelector("svg")!).color), ground: rgb(getComputedStyle(e).backgroundColor) });
        return [...seen];
      });
      expect(glyphs.map(([kind]) => kind).sort()).toEqual(["added", "changed", "fixed"]);
      for (const [kind, c] of glyphs) expect(contrast(c.glyph, c.ground), `${scheme} ${kind} glyph on its tint`).toBeGreaterThanOrEqual(3);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), `${width} px`).toBe(false);
        await settled(page, "#changelog button");
        const heights = await page.locator("#changelog button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
        expect(Math.min(...heights), `${width} px`).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test("keyboard: the first Tab stop is a skip link, then Open the editor; focus is visible", async ({ page }) => {
    await page.goto("/about");
    await page.keyboard.press("Tab");
    // Safari leaves links out of the Tab order unless "Press Tab to highlight each item" is on, and
    // Playwright's WebKit differs by platform (share-design.spec.ts): read it from the browser.
    const skip = page.getByRole("link", { name: "Skip to the content" });
    const linksAreStops = await skip.evaluate((a) => a === document.activeElement);
    if (!linksAreStops) {
      expect(test.info().project.name, "only WebKit may skip links").toBe("webkit");
      await skip.focus();
    }
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    if (linksAreStops) {
      // The home link, the bar's three section links (features, the editor, what's new), then Open the editor.
      for (const name of ["ExecFlow", "features", "the editor", "what's new"]) {
        await page.keyboard.press("Tab");
        await expect(page.locator(".about-head").getByRole("link", { name, exact: true })).toBeFocused();
      }
      await page.keyboard.press("Tab");
    } else {
      await page.locator(".about-head .about-btn").focus();
    }
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      return { text: el.textContent?.trim(), outline: getComputedStyle(el).outlineStyle };
    });
    expect(focused.text).toBe("Open the editor");
    expect(focused.outline).not.toBe("none");
  });

  test.describe("the launch video", () => {
  // Linux WebKit's player can cancel its own first request for the file: the fixture excuses that
  // (helpers.ts, WEBKIT_MEDIA_PLAYER_CANCEL), and playing is asserted below.
  test("the launch video plays like a hero video once in view: muted, looping, nothing fetched before, and its button pauses it for good", async ({ page, request }) => {
    const media: string[] = [];
    page.on("request", (r) => (/\.(mp4|webm)$/.test(new URL(r.url()).pathname) ? media.push(r.url()) : null));
    await page.goto("/about");
    const stage = page.locator("#launch-video .about-stage");
    const video = stage.locator("video");
    const button = stage.getByRole("button");
    // A press where the button is on screen, as a person makes it. Firefox's click() scrolled the page
    // first (y 3468 to 4071 with the button already in view), so most of the video left the screen, the
    // player paused itself out of view, and the press then met "Play video" (CI run 43911676402).
    const press = async () => {
      const y = await page.evaluate(() => scrollY);
      const box = (await button.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      expect(await page.evaluate(() => scrollY), "the press didn't scroll the page").toBe(y);
    };
    // Below the fold: no file yet (Linux WebKit fetches a source even with preload="none").
    await expect(stage).toHaveAttribute("data-video", "idle");
    await page.waitForTimeout(500);
    expect(media).toEqual([]);
    expect(await video.evaluate((v: HTMLVideoElement) => ({ controls: v.controls, autoplay: v.autoplay, muted: v.muted, loop: v.loop, src: v.getAttribute("src") }))).toEqual({ controls: false, autoplay: false, muted: true, loop: true, src: null });
    await stage.scrollIntoViewIfNeeded();
    const h264 = await video.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640028"') !== "");
    if (!h264) {
      // Only an engine that can't decode H.264 may stop short of playing (some Playwright builds).
      await expect(stage).toHaveAttribute("data-video", /^(still|unplayable)$/, { timeout: 10_000 });
    } else {
      await expect(stage).toHaveAttribute("data-video", "playing", { timeout: 15_000 });
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5_000 }).toBeGreaterThan(0.3);
      await expect(button).toHaveText("Pause video");
      // A log of what the page saw around the press, so a failure says whether the click arrived
      // (CI Firefox runs 41608296840 and 41619117987 kept "playing"; no trace was kept).
      await stage.evaluate((el) => {
        const v = el.querySelector("video")!;
        const log: string[] = ((window as unknown as { videoLog: string[] }).videoLog = []);
        const note = (what: string) => log.push(`${Math.round(performance.now())} ${what} paused=${v.paused} state=${el.dataset.video} y=${Math.round(scrollY)}`);
        note("before click");
        for (const t of ["pointerdown", "pointerup", "click"]) el.querySelector("button")!.addEventListener(t, () => note(t), { capture: true });
        for (const t of ["play", "playing", "pause", "waiting", "seeking"]) v.addEventListener(t, () => note(t));
      });
      await press();
      await expect(stage).toHaveAttribute("data-video", "paused").catch(async (e: Error) => {
        throw new Error(`${e.message}\nvideo log:\n${(await page.evaluate(() => (window as unknown as { videoLog: string[] }).videoLog)).join("\n")}`);
      });
      await expect(button).toHaveText("Play video");
      // A pause by the button holds: out of view and back, it stays paused.
      await page.evaluate(() => scrollTo(0, 0));
      await page.waitForTimeout(300);
      await stage.scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
      await press();
      // As long as the first start: a software decoder (Linux WebKit in CI) may need to fill its
      // buffer again after the pause (run 40590457063 was still "paused" at 5 s).
      await expect(stage).toHaveAttribute("data-video", "playing", { timeout: 15_000 });
    }
    // Its text equivalent names every scene and offers the file; the poster and the file are served.
    await expect(page.locator("#video-text li")).toHaveCount(6);
    const file = await video.getAttribute("data-src");
    await expect(page.locator("#video-text a[download]")).toHaveAttribute("href", file!);
    await expect(video).toHaveAttribute("aria-describedby", "video-text");
    for (const path of [await video.getAttribute("poster"), file]) expect((await request.get(path!)).status(), path!).toBe(200);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: the poster and the video are the ${scheme} ones, and the other scheme's are never fetched`, async ({ page }) => {
      const media: string[] = [];
      page.on("request", (r) => (/\/media\/launch-/.test(r.url()) ? media.push(new URL(r.url()).pathname) : null));
      // Count from the last load on: openIn's first load is in the default scheme (emulation set
      // before the first navigation can be dropped, Firefox), then it emulates and reloads.
      page.on("framenavigated", (f) => (f === page.mainFrame() ? (media.length = 0) : null));
      await openIn(page, "/about", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      const stage = page.locator("#launch-video .about-stage");
      const video = stage.locator("video");
      const want = scheme === "dark" ? { poster: "data-poster-dark", src: "data-src-dark" } : { poster: "data-poster", src: "data-src" };
      const poster = (await video.getAttribute(want.poster))!;
      const file = (await video.getAttribute(want.src))!;
      expect(poster).toMatch(scheme === "dark" ? /-dark-poster\./ : /^\/media\/launch-[\d.]+-poster\./);
      await expect(video).toHaveAttribute("poster", poster);
      await stage.scrollIntoViewIfNeeded();
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.getAttribute("src"))).toBe(file);
      await expect(stage).toHaveAttribute("data-video", /^(loading|playing|still|unplayable)$/);
      await page.waitForTimeout(300);
      const other = scheme === "dark" ? ["data-poster", "data-src"] : ["data-poster-dark", "data-src-dark"];
      const others = await Promise.all(other.map((a) => video.getAttribute(a)));
      expect(media.filter((m) => others.includes(m)), "the other scheme's files").toEqual([]);
      expect(media).toContain(poster);
    });

    test(`${scheme}: the video's button keeps a solid ground under the pointer (never its label straight over the picture)`, async ({ page }) => {
      await openIn(page, "/about", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      // The button shows once the video starts, in view.
      await page.locator("#launch-video .about-stage").scrollIntoViewIfNeeded();
      const button = page.locator("#launch-video .about-play");
      await expect(button).toBeVisible();
      // The computed ground's alpha: "rgba(r, g, b, a)" or "color(srgb r g b / a)"; no alpha means opaque.
      const alpha = async () => {
        const bg = await button.evaluate((b) => getComputedStyle(b).backgroundColor);
        // Only the 4-part forms carry alpha; "rgb(255, 255, 255)" ends in a channel, not an alpha.
        const m = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\)$/.exec(bg) ?? /\/\s*([\d.]+)\)$/.exec(bg);
        return { bg, a: m ? Number(m[1]) : 1 };
      };
      expect((await alpha()).a, "at rest").toBe(1);
      await button.hover();
      const hovered = await alpha();
      expect(hovered.a, `under the pointer: ${hovered.bg}`).toBe(1);
      // And the hover still shows: its ground differs from the rest state.
      await page.mouse.move(0, 0);
      expect((await alpha()).bg).not.toBe(hovered.bg);
    });
  }

  test("a press on Pause video pauses it, even at a moment the player reports itself paused", async ({ page }) => {
    // The press means what the label says. The click used to read player.paused, so a moment where
    // that read true (a stall, a loop seek) turned a press on "Pause video" into another play.
    await page.goto("/about");
    const stage = page.locator("#launch-video .about-stage");
    await stage.scrollIntoViewIfNeeded();
    test.skip(!(await stage.locator("video").evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640028"') !== "")), "this browser can't decode the file");
    await expect(stage).toHaveAttribute("data-video", "playing", { timeout: 15_000 });
    const button = stage.getByRole("button");
    await expect(button).toHaveText("Pause video");
    // Report paused for the press only; the real pause() still runs underneath.
    await stage.locator("video").evaluate((v: HTMLVideoElement) => {
      Object.defineProperty(v, "paused", { configurable: true, get: () => true });
      v.addEventListener("pause", () => delete (v as unknown as { paused?: boolean }).paused, { once: true });
    });
    await button.click();
    await expect(stage).toHaveAttribute("data-video", "paused");
    expect(await stage.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  });

  test("a repeated playing event leaves the button and the stage untouched", async ({ page }) => {
    // "playing" comes again after every stall (a slow decoder). Each one rewrote the label, and a
    // label rewritten between press and release drops the click: Pause did nothing (WebKit 3 in 10
    // locally; likely CI Firefox, run 41608296840).
    await page.goto("/about");
    const stage = page.locator("#launch-video .about-stage");
    await stage.scrollIntoViewIfNeeded();
    test.skip(!(await stage.locator("video").evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640028"') !== "")), "this browser can't decode the file");
    await expect(stage).toHaveAttribute("data-video", "playing", { timeout: 15_000 });
    const changes = await stage.evaluate(async (el) => {
      const seen: string[] = [];
      const watch = new MutationObserver((records) => seen.push(...records.map((r) => `${r.type} ${r.attributeName ?? ""}`)));
      watch.observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
      const v = el.querySelector("video")!;
      // Only while it plays: a real pause would be a real change.
      if (v.paused) return null;
      for (let i = 0; i < 20; i++) v.dispatchEvent(new Event("playing"));
      await new Promise((r) => setTimeout(r, 50));
      watch.disconnect();
      return seen;
    });
    test.skip(changes === null, "the video paused by itself before the check");
    expect(changes).toEqual([]);
  });

  test("clicked while the file is still loading, the button pauses the video (its label said Pause), and the pause holds", async ({ page }) => {
    // The file is held back, as on a slow connection: play() has started, no frame has come yet.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let routed = false;
    await page.route(/\/media\/launch-[^/]+\.mp4$/, async (route) => {
      routed = true;
      await held;
      // The player may have dropped the request meanwhile.
      await route.fallback().catch(() => {});
    });
    await page.goto("/about");
    const stage = page.locator("#launch-video .about-stage");
    const video = stage.locator("video");
    const button = stage.getByRole("button");
    await stage.scrollIntoViewIfNeeded();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
    // The section's reveal (a 16 px rise) has ended: on a moving target the click rescrolled first,
    // and in WebKit that scroll took the video out of view for a moment, so the page paused it (out
    // of view) and the click then played it again.
    await expect.poll(() => page.locator("#launch-video").evaluate((s) => getComputedStyle(s).transform)).toBe("none");
    if (routed) {
      await expect(stage).toHaveAttribute("data-video", "loading");
    } else {
      // Playwright's WebKit loads media outside page.route here, so the file can't be held back: it
      // may already be playing. The click must pause it all the same.
      expect(test.info().project.name, "only WebKit may load the video outside page.route").toBe("webkit");
      await expect(stage).toHaveAttribute("data-video", /^(loading|playing)$/);
    }
    await expect(button).toHaveText("Pause video");
    await button.click();
    await expect(stage).toHaveAttribute("data-video", "paused");
    await expect(button).toHaveText("Play video");
    release();
    await page.waitForTimeout(1500);
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await expect(stage).toHaveAttribute("data-video", "paused");
  });

  test("a file that can't be decoded: the button goes, and stays gone when the video comes into view again", async ({ page }) => {
    // The real file's header and the start of its data, then noise (the same each run): the player
    // reads the metadata, starts, and fails to decode (MEDIA_ERR_DECODE). A play() after that still
    // fires "play", and that once brought the button back as "Pause video".
    const name = readdirSync("public/media").find((f) => /^launch-.+\.mp4$/.test(f))!;
    const body = readFileSync(join("public/media", name));
    let seed = 12345;
    for (let i = 12 * 1024; i < body.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      body[i] = seed & 0xff;
    }
    let routed = false;
    await page.route(/\/media\/launch-[^/]+\.mp4$/, (route) => {
      routed = true;
      return route.fulfill({ status: 200, contentType: "video/mp4", body });
    });
    // Counts the page's play() calls: after a decode error Linux WebKit (CI run on 1bc4da4) leaves
    // the video paused when asked again, where Chromium and Firefox start it, so "the page asked it
    // to play" is read from the calls, not from paused.
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      (window as unknown as { plays: number }).plays = 0;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        (window as unknown as { plays: number }).plays++;
        return play.call(this);
      };
    });
    const plays = () => page.evaluate(() => (window as unknown as { plays: number }).plays);
    await page.goto("/about");
    const stage = page.locator("#launch-video .about-stage");
    const button = stage.locator(".about-play");
    await stage.scrollIntoViewIfNeeded();
    await expect(stage).toHaveAttribute("data-video", /^(unplayable|playing)$/, { timeout: 15_000 });
    if (!routed) {
      // Playwright's WebKit loads media outside page.route here: it got the real file.
      expect(test.info().project.name, "only WebKit may load the video outside page.route").toBe("webkit");
      test.info().annotations.push({ type: "skip-reason", description: "the corrupt file can't be served to WebKit's media loader" });
      return;
    }
    await expect(stage).toHaveAttribute("data-video", "unplayable");
    await expect(button).toBeHidden();
    // Out of view and back: the page asks it to play again.
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(400);
    const before = await plays();
    await stage.scrollIntoViewIfNeeded();
    await expect.poll(plays).toBeGreaterThan(before);
    await page.waitForTimeout(500);
    await expect(stage).toHaveAttribute("data-video", "unplayable");
    await expect(button).toBeHidden();
  });
  });

  test("with reduced motion the launch video never starts by itself: the poster, and a Play button", async ({ page }) => {
    const media: string[] = [];
    page.on("request", (r) => (/\.(mp4|webm)$/.test(new URL(r.url()).pathname) ? media.push(r.url()) : null));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/about");
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "reduced motion applied").toBe(true);
    const stage = page.locator("#launch-video .about-stage");
    await stage.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await expect(stage).toHaveAttribute("data-video", "still");
    await expect(stage.getByRole("button")).toHaveText("Play video");
    expect(await stage.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    expect(media).toEqual([]);
  });
});

// The Living Graph hero (redesign 9, 2026-11-17, src/about/graph.ts): sum_evens folds from its code
// into its flowchart, then runs; pass counts, the output and the step readout come from the trace in
// src/about/living-graph.ts (unit-tested there). The stage says its state in data-phase (idle, fold,
// edges, ready, run, done) and data-step, so these wait on attributes, never on wording or time.
test.describe("the hero stage", () => {
  test.use({ serviceWorkers: "block" });
  // A pass count reads "x7" with the multiplication sign (U+00D7), built from its code point.
  const times = (n: number) => String.fromCodePoint(0xd7) + n;
  const BADGES = [1, 1, 7, 6, 3, 1, 1].map(times);
  const NODE_ORDER = ["start", "init", "loop", "test", "add", "out", "end"];
  const badges = (page: import("@playwright/test").Page) =>
    page.evaluate((order) => order.map((id) => {
      const b = document.querySelector(`#lg-graph .nd[data-node="${id}"] .badge`)!;
      return b.classList.contains("on") ? b.textContent : "";
    }), NODE_ORDER);
  const readout = (page: import("@playwright/test").Page) => page.locator("#lg-readout").evaluate((e) => e.textContent!.replace(/\s+/g, " ").trim());

  test("the headline and lede start readable, before any motion has run", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/about");
    for (const sel of ["h1", ".about-lede"]) {
      expect(await page.locator(sel).evaluate((e) => getComputedStyle(e).opacity), sel).toBe("1");
      await expect(page.locator(sel)).toBeInViewport();
    }
  });

  test("with reduced motion: the run's final state at once, nothing plays by itself", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/about");
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "reduced motion applied").toBe(true);
    const stage = page.locator("#lg-stage");
    await expect(stage).toHaveAttribute("data-phase", "done");
    await expect(stage).toHaveAttribute("data-step", "19");
    expect(await badges(page)).toEqual(BADGES);
    await expect(page.locator("#lg-out")).toHaveText("12");
    expect(await readout(page)).toMatch(/^step 19\/19/);
    expect(await readout(page)).toMatch(/total = 12$/);
    // The lines that ran carry their counts (Python: init 1, loop 7, test 6, add 3, out 1).
    expect(await page.locator("#lg-code .hits").allTextContents()).toEqual([1, 7, 6, 3, 1].map(times));
    await expect(page.locator("#lg-run-label")).toHaveText("Run again");
    // Nothing moves: no flying code, no endless dash, and a second later it is still at the end.
    await expect(page.locator("#lg-fly *")).toHaveCount(0);
    expect(await stage.evaluate((s) => s.getAnimations({ subtree: true }).length)).toBe(0);
    await page.waitForTimeout(1500);
    await expect(stage).toHaveAttribute("data-step", "19");
  });

  test("the stepper works by keys: Replay rewinds, ArrowRight and ArrowLeft step, End and Home jump; each step is announced", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/about");
    const stage = page.locator("#lg-stage");
    await expect(stage).toHaveAttribute("data-phase", "done");
    await page.locator("#lg-replay").click();
    await expect(stage).toHaveAttribute("data-step", "0");
    await expect(page.locator("#lg-out")).toHaveText("nothing printed yet");
    // Step 0 is the first of the run's 20 visits: the program stands at Start, which has run once;
    // nothing else has (src/about/living-graph.ts STATES[0], as in the reference).
    expect(await badges(page)).toEqual([times(1), "", "", "", "", "", ""]);
    await expect(page.locator("#lg-graph .edge.hot")).toHaveCount(0);
    await expect(page.locator("#lg-run-label")).toHaveText("Run");
    await expect(page.locator("#lg-back")).toBeDisabled();
    await page.locator("#lg-fwd").focus();
    await page.keyboard.press("ArrowRight");
    await expect(stage).toHaveAttribute("data-step", "1");
    await expect(page.locator("#lg-live")).toHaveText("Step 1 of 19: total is set to 0");
    await expect(page.locator("#lg-code li.now")).toHaveAttribute("data-line", "1");
    await page.keyboard.press("ArrowRight");
    await expect(stage).toHaveAttribute("data-step", "2");
    await expect(page.locator("#lg-code li.now")).toHaveAttribute("data-line", "2");
    await page.keyboard.press("ArrowLeft");
    await expect(stage).toHaveAttribute("data-step", "1");
    await page.keyboard.press("End");
    await expect(stage).toHaveAttribute("data-step", "19");
    expect(await badges(page)).toEqual(BADGES);
    await expect(page.locator("#lg-out")).toHaveText("12");
    await expect(page.locator("#lg-fwd")).toBeDisabled();
    await page.locator("#lg-back").focus();
    await page.keyboard.press("Home");
    await expect(stage).toHaveAttribute("data-step", "0");
    // The step buttons have names and are at least 44 px (primary controls).
    for (const id of ["#lg-run", "#lg-back", "#lg-fwd", "#lg-replay"]) {
      const box = (await page.locator(id).boundingBox())!;
      expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(44);
    }
    await expect(page.locator("#lg-back")).toHaveAccessibleName("Step back");
    await expect(page.locator("#lg-fwd")).toHaveAccessibleName("Step forward");
  });

  test("with motion: the code folds into the chart and runs by itself to the same counts; Pause holds it", async ({ page }) => {
    test.setTimeout(60_000);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/about");
    const stage = page.locator("#lg-stage");
    await expect(stage).toHaveAttribute("data-phase", /^(fold|edges|ready|run)$/, { timeout: 10_000 });
    await expect(stage).toHaveAttribute("data-phase", "done", { timeout: 40_000 });
    await expect(stage).toHaveAttribute("data-step", "19");
    expect(await badges(page)).toEqual(BADGES);
    await expect(page.locator("#lg-out")).toHaveText("12");
    await expect(page.locator("#lg-fly *")).toHaveCount(0);
    // Replay runs it again; Run (now Pause) holds it where it is, and every edge stops moving.
    await page.locator("#lg-replay").click();
    await expect(stage).toHaveAttribute("data-phase", "run", { timeout: 10_000 });
    await expect(stage).toHaveAttribute("data-playing", "true");
    await expect(page.locator("#lg-run-label")).toHaveText("Pause");
    // Pause once the run has moved: held at step 0 nothing has run yet, and the button rightly says
    // Run (runLabel, unit-tested); past it, Resume.
    await expect(stage).not.toHaveAttribute("data-step", "0", { timeout: 10_000 });
    await page.locator("#lg-run").click();
    await expect(stage).toHaveAttribute("data-playing", "false");
    const held = await stage.getAttribute("data-step");
    await page.waitForTimeout(1200);
    await expect(stage).toHaveAttribute("data-step", held!);
    await expect(page.locator("#lg-run-label")).toHaveText("Resume");
    expect(await stage.evaluate((s) => s.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations === Infinity).length), "no endless motion while paused").toBe(0);
    // The held pulse rests where its edge meets the box, never over the box's words.
    const rest = await page.locator("#lg-graph").evaluate((svg) => {
      const core = svg.querySelector(".pulse.on .p-core")?.getBoundingClientRect();
      const label = svg.querySelector(".nd.now .lbl")?.getBoundingClientRect();
      if (!core || !label) return null;
      const x = core.left + core.width / 2;
      const y = core.top + core.height / 2;
      return { onLabel: x > label.left && x < label.right && y > label.top && y < label.bottom };
    });
    if (held !== "0" && held !== "19") expect(rest, "a held run shows its pulse").toEqual({ onLabel: false });
  });

  test("the 01 / 03 switcher shows the same program in Python, C and C++, by click and by arrow keys", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/about");
    const tabs = page.getByRole("tablist", { name: "Language of the sample program" });
    const code = () => page.locator("#lg-code .src").evaluateAll((els) => els.map((e) => e.textContent!.replace(/\s+$/, "")));
    await expect(tabs.getByRole("tab", { name: "Python" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#lg-sw-idx")).toHaveText("01");
    expect(await code()).toEqual(["total = 0", "for n in range(1, 7):", "    if n % 2 == 0:", "        total += n", "print(total)"]);
    await tabs.getByRole("tab", { name: "C", exact: true }).click();
    await expect(tabs.getByRole("tab", { name: "C", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#lg-sw-idx")).toHaveText("02");
    await expect(page.locator("#lg-sw-file")).toHaveText("sum_evens.c");
    const c = await code();
    expect(c[0]).toBe("#include <stdio.h>");
    expect(c[7]).toBe('    printf("%d\\n", total);');
    await expect(page.locator('#lg-graph .nd[data-node="out"] .lbl')).toHaveText('printf("%d\\n", total);');
    // The panel is labelled by the chosen tab; the final state again (reduced motion: nothing plays).
    await expect(page.locator("#lg-stage-panel")).toHaveAttribute("aria-labelledby", "lg-tab-c");
    await expect(page.locator("#lg-stage")).toHaveAttribute("data-step", "19");
    await tabs.getByRole("tab", { name: "C", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "C++" })).toBeFocused();
    await expect(tabs.getByRole("tab", { name: "C++" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#lg-sw-idx")).toHaveText("03");
    expect((await code())[7]).toBe("    std::cout << total << '\\n';");
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "Python" })).toBeFocused();
    await expect(page.locator("#lg-sw-idx")).toHaveText("01");
  });

  test("a node can be nudged by pointer or arrow keys and springs back; Enter lights its line of code", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/about");
    const stage = page.locator("#lg-stage");
    await expect(stage).toHaveAttribute("data-phase", /^(ready|run|done)$/, { timeout: 20_000 });
    const node = page.locator('#lg-graph .nd[data-node="test"]');
    await expect(node).toHaveAttribute("role", "button");
    // Its label, then how often it ran (the count its badge shows: WCAG 2.5.3), then its line.
    await expect(node).toHaveAccessibleName(/^Decision n % 2 == 0, (not run yet|\d+ runs?), line 3\./);
    // Pressed where a person aims, on the box's own shape: the group's box is no target (Firefox
    // counts its empty count badge's text into it, so its centre can fall outside the diamond).
    const box = (await node.locator(".shape").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 10, { steps: 6 });
    const moved = await node.evaluate((n) => (n as SVGGElement).style.transform);
    expect(moved, "follows the pointer").toMatch(/translate\(/);
    // Never further than 18 chart units from home.
    const [dx, dy] = moved.match(/-?[\d.]+/g)!.map(Number);
    expect(Math.hypot(dx, dy)).toBeLessThanOrEqual(18.01);
    await page.mouse.up();
    await expect.poll(() => node.evaluate((n) => (n as SVGGElement).style.transform), { timeout: 3_000 }).toBe("");
    await node.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => node.evaluate((n) => (n as SVGGElement).style.transform)).toMatch(/translate\(/);
    await expect.poll(() => node.evaluate((n) => (n as SVGGElement).style.transform), { timeout: 3_000 }).toBe("");
    await page.keyboard.press("Enter");
    await expect(page.locator('#lg-code li[data-line="3"]')).toHaveClass(/linked/);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: the chart is drawn in the page's own tokens: nodes, their outline, and the taken path`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openIn(page, "/about", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      await expect(page.locator("#lg-stage")).toHaveAttribute("data-phase", "done");
      const colours = await page.evaluate(() => {
        const probe = document.createElement("span");
        document.body.append(probe);
        const resolve = (v: string) => ((probe.style.color = `var(${v})`), getComputedStyle(probe).color);
        const got = (sel: string, prop: "fill" | "stroke") => getComputedStyle(document.querySelector(sel)!)[prop];
        const out = {
          node: [got('#lg-graph .nd[data-node="init"] .shape', "fill"), resolve("--lg-node")],
          outline: [got('#lg-graph .nd[data-node="init"] .shape', "stroke"), resolve("--lg-node-edge")],
          taken: [got('#lg-graph [data-edge="test>add"] .e-hot', "stroke"), resolve("--lg-flow")],
          badge: [got('#lg-graph .nd[data-node="loop"] .badge rect', "fill"), resolve("--lg-pulse")],
          page: [getComputedStyle(document.body).backgroundColor, resolve("--lg-ground")],
        };
        probe.remove();
        return out;
      });
      for (const [part, [is, want]] of Object.entries(colours)) expect(is, part).toBe(want);
    });
  }

  test("the light/dark toggle switches the page, is remembered for this page, and leaves the editor's theme alone", async ({ page }) => {
    await openIn(page, "/about", "light");
    const toggle = page.getByRole("button", { name: "Dark theme" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await ground();
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await ground()).not.toBe(light);
    expect(await page.evaluate(() => localStorage.getItem("codeeditor:about-scheme"))).toBe("dark");
    expect(await page.evaluate(() => localStorage.getItem("codeeditor:theme-paint")), "the editor's theme is untouched").toBeNull();
    await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", "#0b0c11");
    // Remembered: the device still says light, the page opens dark (about-boot.js, before the first paint).
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await ground()).toBe(light);
  });

  for (const width of [390, 320]) {
    test(`${width} px: the stage fits (no sideways scroll), its tabs and controls stay 44 px, and the chart stays in the column`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/about");
      await expect(page.locator("#lg-stage")).toHaveAttribute("data-phase", "done");
      expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
      const sizes = await page.locator("#lg-stage").evaluate((s) => [...s.querySelectorAll("button")].map((b) => ({ id: b.id || b.textContent, ...b.getBoundingClientRect().toJSON() })));
      for (const b of sizes) expect(Math.min(b.width, b.height), b.id!).toBeGreaterThanOrEqual(44);
      const [graph, col] = await Promise.all([page.locator("#lg-graph").boundingBox(), page.locator("#lg-stage").boundingBox()]);
      expect(graph!.x).toBeGreaterThanOrEqual(col!.x - 0.5);
      expect(graph!.x + graph!.width).toBeLessThanOrEqual(col!.x + col!.width + 0.5);
    });
  }

  test("what's new opens with the two latest releases on a commit line, each a link to its entry", async ({ page }) => {
    await page.goto("/about");
    const commits = page.locator("#changelog .lg-commit");
    await expect(commits).toHaveCount(2);
    for (const [n, r] of CHANGELOG.slice(0, 2).entries()) {
      await expect(commits.nth(n).locator(".lg-ver")).toContainText(r.version);
      await expect(commits.nth(n).locator("a")).toHaveText(r.title);
      await expect(commits.nth(n).locator("a")).toHaveAttribute("href", `#v${r.version.replaceAll(".", "-")}`);
    }
    await expect(commits.first()).toHaveClass(/latest/);
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    await expect(page.locator(".about-hero").getByRole("link", { name: /^What's new in / })).toHaveText(`What's new in ${pkg.version.split(".").slice(0, 2).join(".")}`);
    await commits.first().locator("a").click();
    await expect(page.locator(`#v${CHANGELOG[0].version.replaceAll(".", "-")}`)).toBeFocused();
  });

  test("with scripts off the hero still reads: the headline, the lede, Open the editor and the program's five lines; nothing moves", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" });
    const page = await context.newPage();
    const seen: string[] = [];
    page.on("request", (r) => seen.push(new URL(r.url()).pathname));
    await page.goto("/about");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(".about-lede")).toBeVisible();
    await expect(page.locator(".about-hero").getByRole("link", { name: "Open the editor" })).toBeVisible();
    await expect(page.locator("#lg-code li")).toHaveCount(5);
    await expect(page.locator("#lg-code li").first()).toContainText("total = 0");
    // No picture of its own. The page's own media further down (the flowchart screenshot, the
    // video's poster) may load: with scripts off, browsers turn lazy loading off.
    const pageMedia = /^\/media\/(about-flowchart-|launch-)/;
    expect(seen.filter((p) => /\.(webp|avif|png|svg|mp4)$/.test(p) && !p.startsWith("/icons/") && !pageMedia.test(p))).toEqual([]);
    expect(await page.locator("#lg-stage").evaluate((w) => [w, ...w.querySelectorAll("*")].some((e) => getComputedStyle(e).animationName !== "none"))).toBe(false);
    await context.close();
  });

  test("reduced motion turned on mid-visit stops the launch video", async ({ page }) => {
    await page.goto("/about");
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "reduced motion applied").toBe(true);
    // The launch video no longer starts by itself in view; its button still plays it.
    const stage = page.locator("#launch-video .about-stage");
    await stage.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await expect(stage).toHaveAttribute("data-video", "still");
    expect(await stage.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await expect(stage.getByRole("button")).toHaveText("Play video");
  });
});

// After a release, an older service worker keeps serving its own precached about.html until the user
// takes the update (it waits: an editor tab can hold unsaved text). That page must still find its
// code: every script and stylesheet it names is in the same precache. The page's entry once lived
// in assets/a/ (kept out of the precache), and the live About page lost its changelog after the
// next deploy.
test("every script and stylesheet the About page names is precached with it", async ({ request }) => {
  const html = await (await request.get("/about")).text();
  const refs = [...html.matchAll(/<(?:script[^>]*\ssrc|link[^>]*\shref)="([^"]+\.(?:js|css))"/g)].map((m) => m[1].replace(/^\//, ""));
  expect(refs.length).toBeGreaterThan(1);
  const sw = await (await request.get("/sw.js")).text();
  for (const ref of refs) expect(sw, `${ref} is not in the service worker's precache`).toContain(`"${ref}"`);
  expect(refs.filter((r) => r.startsWith("assets/a/"))).toEqual([]);
});

test("the editor's first visit loads nothing of the About page", async ({ page, request }) => {
  const html = await (await request.get("/")).text();
  expect(html).not.toContain("/assets/a/");
  const seen: string[] = [];
  page.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await page.goto("/");
  await expect(page.locator("#app")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  expect(seen.filter((p) => p.startsWith("/assets/a/") || p.startsWith("/media/"))).toEqual([]);
});

// "Your colours" (2026-11-04, owner: "an actual preview of themes instead of just a carousel"): one
// small editor window painted in the chosen theme's own palette, and a native radio per theme.
test.describe("the theme preview", () => {
  test.use({ serviceWorkers: "block" });
  const picks = BUILT_IN.filter((t) => !t.system);
  const byId = (id: string) => picks.find((t) => t.id === id)!;
  const short = (id: string) => byId(id).name.replace(/^ExecFlow /, "");
  const rgb = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgb(${r}, ${g}, ${b})`;
  };
  /** What the window should show for a theme: its ground, code ground, Run fill and keyword colour. */
  const expected = (id: string) => {
    const p = themePalette(byId(id)).palette;
    return { frame: rgb(p.surface), code: rgb(p.bg), run: rgb(p.action), keyword: rgb(p["syn-keyword"]) };
  };
  const look = (page: import("@playwright/test").Page) =>
    page.locator(".tp-window").evaluate((w) => {
      const css = (sel: string, prop: "backgroundColor" | "color") => getComputedStyle(w.querySelector(sel)!)[prop];
      return { frame: getComputedStyle(w).backgroundColor, code: css(".tp-code", "backgroundColor"), run: css(".tp-run", "backgroundColor"), keyword: css(".tp-code .k", "color") };
    });
  const group = (page: import("@playwright/test").Page) => page.getByRole("radiogroup", { name: "Preview a theme" });

  for (const scheme of ["light", "dark"] as const) {
    test(`${scheme}: one choice per theme, the page's own theme chosen first, the window in its colours`, async ({ page }) => {
      await openIn(page, "/about", scheme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      await expect(group(page).getByRole("radio")).toHaveCount(picks.length);
      await expect(page.locator("[data-theme-count]").first()).toHaveText(String(picks.length));
      const own = `electric-blue-${scheme}`;
      await expect(group(page).getByRole("radio", { checked: true })).toHaveAccessibleName(short(own));
      await expect(page.locator(".tp-caption")).toContainText(short(own));
      expect(await look(page)).toEqual(expected(own));
    });

    test(`${scheme}: arrow keys and a press choose a theme, and the window repaints in its colours; axe clean`, async ({ page }) => {
      await openIn(page, "/about", scheme);
      const checked = group(page).getByRole("radio", { checked: true });
      await checked.focus();
      const from = picks.findIndex((t) => t.id === `electric-blue-${scheme}`);
      await page.keyboard.press("ArrowDown");
      const next = picks[from + 1]!;
      await expect(checked).toHaveAccessibleName(short(next.id));
      await expect(page.locator(".tp-caption")).toContainText(short(next.id));
      expect(await look(page)).toEqual(expected(next.id));
      // A theme of the other scheme paints the window, never the page around it.
      const other = scheme === "light" ? "dracula" : "github-light";
      await group(page).getByRole("radio", { name: short(other), exact: true }).check();
      expect(await look(page)).toEqual(expected(other));
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      const axe = await new AxeBuilder({ page }).include(".about-themes").withTags(AXE_TAGS).analyze();
      expect(axe.violations.map((v) => `${v.id} (${v.impact}) x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
    });
  }

  test("the theme chosen in the editor is the one shown first", async ({ page }) => {
    await page.goto("/about");
    await page.evaluate(() => localStorage.setItem("codeeditor:theme", "nord"));
    await page.reload();
    await expect(group(page).getByRole("radio", { checked: true })).toHaveAccessibleName(short("nord"));
    expect(await look(page)).toEqual(expected("nord"));
  });

  // The old defaults move to Electric Blue once (themes.ts isOldDefault, the owner's call 2026-11-18).
  // The About page may be the first page a moved device opens: it previews what the editor will paint,
  // and a Signal chosen again in this build (marked "electric-blue") stays Signal.
  for (const [saved, seen, shown] of [
    ["signal", "signal", "electric-blue-light"],
    ["deep-field", null, "electric-blue-light"],
    ["signal", "electric-blue", "signal-light"],
  ] as const) {
    test(`a saved ${saved} marked ${seen ?? "nothing"} previews ${shown} first`, async ({ page }) => {
      await page.goto("/about");
      await page.evaluate(([id, mark]) => {
        localStorage.setItem("codeeditor:theme", id);
        if (mark) localStorage.setItem("codeeditor:theme-default", mark);
      }, [saved, seen] as const);
      await openIn(page, "/about", "light");
      await expect(group(page).getByRole("radio", { checked: true })).toHaveAccessibleName(short(shown));
      expect(await look(page)).toEqual(expected(shown));
    });
  }

  test("phone: a short list first, Show all reveals every theme; 44 px choices; nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openIn(page, "/about", "light");
    const radios = group(page).getByRole("radio");
    const visible = async () => (await radios.evaluateAll((rs) => rs.filter((r) => (r.closest("label") as HTMLElement).offsetParent !== null).length));
    expect(await visible()).toBeLessThan(picks.length);
    const more = page.getByRole("button", { name: `Show all ${picks.length} themes` });
    await more.scrollIntoViewIfNeeded();
    await more.click();
    expect(await visible()).toBe(picks.length);
    await expect(more).toBeHidden();
    await settled(page, ".tp-choice");
    const heights = await page.locator(".tp-choice").evaluateAll((ls) => ls.map((l) => l.getBoundingClientRect().height));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test("desktop: every theme is listed at once, with no Show all", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openIn(page, "/about", "dark");
    await expect(page.locator(".tp-choice").last()).toBeVisible();
    await expect(page.getByRole("button", { name: /Show all \d+ themes/ })).toBeHidden();
  });
});

test("with the service worker in control, /about works offline after one visit, and / is still the editor", async ({ page, context }) => {
  test.setTimeout(240_000);
  await page.goto("/");
  await expect(page.locator("#app")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.locator('.starter[data-language="python"]').click();
  await expect(page.locator("#status-runtime")).toHaveAttribute("data-state", "ready", { timeout: 90_000 });
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? "none"), { timeout: 120_000 })
    .toBe("activated");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.goto("/about");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // The page's code is all precached (the test above); the hero is markup, so offline it is all there.
  await page.waitForLoadState("networkidle");
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("#changelog .release")).toHaveCount(CHANGELOG.length);
  // The flowchart screenshot, far down the page and never scrolled to online, is there offline too.
  const shotImg = page.locator(".about-shot img");
  await shotImg.scrollIntoViewIfNeeded();
  await expect.poll(() => shotImg.evaluate((i) => ((i as HTMLImageElement).complete ? (i as HTMLImageElement).naturalWidth : 0)), { timeout: 10_000 }).toBeGreaterThan(0);
  await page.goto("/");
  await expect(page.locator("#app")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await context.setOffline(false);
});

// "The run continues" (2027-01-01): below the hero one idea carries down the page. The features'
// spine follows the scroll, each node lights once as the line's front reaches it, and the closing
// section's line runs into End. Nothing fades (text keeps its contrast), and with reduced motion
// everything is at rest from the start.
test.describe("the run continues down the page", () => {
  test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });

  const state = (page: import("@playwright/test").Page) =>
    page.evaluate(() => {
      const tree = document.getElementById("lg-tree")!;
      const nodes = [...tree.querySelectorAll<HTMLElement>(".lg-fnode")];
      return {
        spine: new DOMMatrix(getComputedStyle(tree, "::before").transform).d,
        lit: nodes.map((n) => n.classList.contains("lit")),
        cardShift: nodes.map((n) => new DOMMatrix(getComputedStyle(n.querySelector(".lg-card")!).transform).f),
        cardOpacity: nodes.map((n) => getComputedStyle(n.querySelector(".lg-card")!).opacity),
        scrollTimeline: CSS.supports("animation-timeline: view()"),
      };
    });
  const scrollToTree = (page: import("@playwright/test").Page, offset: number) =>
    page.evaluate((offset) => scrollTo(0, document.getElementById("lg-tree")!.getBoundingClientRect().top + scrollY + offset), offset);

  test("the spine follows the scroll and each node lights once, in order; a card moves but never fades", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openIn(page, "/about", "light");
    // Below the fold: nothing lit, the cards readable where they wait.
    let s = await state(page);
    expect(s.lit).toEqual([false, false, false, false]);
    expect(s.cardOpacity).toEqual(["1", "1", "1", "1"]);
    expect(s.cardShift.every((y) => y > 0), "each card waits a little low").toBe(true);

    // The tree's top a third of the way up the window: the line has started, the first node is lit.
    await scrollToTree(page, -450);
    await expect.poll(async () => (await state(page)).lit).toEqual([true, false, false, false]);
    s = await state(page);
    if (s.scrollTimeline) {
      expect(s.spine, "part of the spine is drawn").toBeGreaterThan(0.05);
      expect(s.spine).toBeLessThan(0.6);
    }
    const part = s.spine;

    // Further: the line is longer and every node it passed is lit; the first card has landed.
    await scrollToTree(page, 150);
    await expect.poll(async () => (await state(page)).lit).toEqual([true, true, true, true]);
    await expect.poll(async () => (await state(page)).cardShift).toEqual([0, 0, 0, 0]);
    await expect.poll(async () => (await state(page)).spine).toBe(1);
    expect(part).toBeLessThanOrEqual(1);

    // Back up: the line follows (where it can), but a node that lit stays lit.
    await scrollToTree(page, -450);
    await page.waitForTimeout(300);
    s = await state(page);
    expect(s.lit).toEqual([true, true, true, true]);
    if (s.scrollTimeline) expect(s.spine).toBeLessThan(0.6);
    // The numbered "node 01" labels are gone: the cards are not a sequence.
    expect(await page.locator("#lg-tree").textContent()).not.toMatch(/node\s*0\d/);
  });

  test("with reduced motion the spine, the nodes and End are at rest from the start", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openIn(page, "/about", "light");
    const s = await state(page);
    expect(s.spine).toBe(1);
    expect(s.cardShift).toEqual([0, 0, 0, 0]);
    expect(await page.locator("#lg-closer").getAttribute("class")).not.toContain("pending");
    expect(await page.locator("#lg-tree").evaluate((t) => t.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await page.locator(".lg-end-line").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).d)).toBe(1);
  });

  test("the closing section's line runs into End once it arrives; the node is decoration", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openIn(page, "/about", "light");
    const closer = page.locator("#lg-closer");
    await expect(closer).toHaveClass(/pending/);
    await expect(page.locator(".lg-end")).toHaveAttribute("aria-hidden", "true");
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect(closer).not.toHaveClass(/pending/);
    await expect.poll(() => page.locator(".lg-end-line").evaluate((e) => new DOMMatrix(getComputedStyle(e).transform).d)).toBe(1);
    await expect.poll(() => page.locator(".lg-end-count").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    // End's outline is the "where the program is now" colour, 3:1 against the node it edges.
    const [edge, ground] = await page.locator(".lg-end-node").evaluate((e) => [getComputedStyle(e).borderTopColor, getComputedStyle(e).backgroundColor]);
    await expect.poll(() => page.locator(".lg-end-node").evaluate((e) => getComputedStyle(e).borderTopColor)).not.toBe("");
    expect(edge).not.toBe(ground);
  });
});
