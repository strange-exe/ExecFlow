// The theme wipe (src/theme/wipe.ts, src/styles/theme-wipe.css): choosing a theme reveals it with one
// circular sweep from the control that chose it, for every theme, through the View Transitions API.
//
// How the tests see it: wipe.ts marks <html data-theme-wipe="running"> while a sweep runs and starts a
// Web Animation (id "theme-wipe") on ::view-transition-new(root). A MutationObserver in the page logs
// each start (the theme it left, the origin and radius read from that animation's keyframes, whether
// the browser really ran it) and each end. Frames are taken by pausing that animation through the Web Animations API at a fixed
// progress, so a screenshot is the same frame every run. The decisions that end in "at once" (no
// origin, reduced motion, no API, a quick run of arrows) are proved by the log staying empty.
import type { Locator, Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng, type RGB } from "./pixels";
import { expect, importFiles, openApp, openFromTree, openIn, openThemePicker, test } from "./helpers";

test.use({ serviceWorkers: "block" });

const WIPE_MS = 400;
const FRAMES = join(process.cwd(), ".claude", "verify", "theme-wipe", "frames");

interface WipeStart {
  from: string | null;
  x: number;
  y: number;
  r: number;
  animated: boolean;
}
interface WipeLog {
  starts: WipeStart[];
  ends: number;
  freeze: number | null;
  frozen: boolean;
  press: { x: number; y: number } | null;
  skips: string[];
}
type Wiped = Window & { __wipes?: WipeLog };

/** Logs every sweep from now on (and the last pointer press, the origin a click should give). */
async function watchWipes(page: Page, freeze: number | null = null) {
  await page.evaluate(([ms, at]) => {
    const w = window as Wiped;
    const log: WipeLog = { starts: [], ends: 0, freeze: at, frozen: false, press: null, skips: [] };
    w.__wipes = log;
    document.addEventListener("pointerdown", (e) => void (log.press = { x: e.clientX, y: e.clientY }), true);
    const root = document.documentElement;
    // Why a browser skipped a sweep (a skipped one rejects `ready`): kept for the failure message.
    if (typeof document.startViewTransition === "function") {
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = ((cb?: ViewTransitionUpdateCallback) => {
        const t = start(cb);
        t.ready.catch((err: unknown) => void log.skips.push(String(err)));
        return t;
      }) as typeof document.startViewTransition;
    }
    const viewAnimations = () => document.getAnimations().filter((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? "").startsWith("::view-transition"));
    let running = false;
    new MutationObserver(() => {
      const on = root.getAttribute("data-theme-wipe") === "running";
      if (on && !running) {
        running = true;
        const entry: WipeStart = { from: root.dataset.themeId ?? null, x: NaN, y: NaN, r: NaN, animated: false };
        log.starts.push(entry);
        let frames = 0;
        const look = () => {
          const found = viewAnimations().find((a) => a.id === "theme-wipe");
          if (found) {
            entry.animated = true;
            // The origin and the radius are in the animation's own keyframes: circle(0px at X Y) to circle(R at X Y).
            const frames2 = (found.effect as KeyframeEffect).getKeyframes() as unknown as { clipPath: string }[];
            const at = /at ([\d.]+)px ([\d.]+)px/.exec(frames2[0].clipPath);
            entry.x = at ? parseFloat(at[1]) : NaN;
            entry.y = at ? parseFloat(at[2]) : NaN;
            entry.r = parseFloat(/circle\(([\d.]+)px/.exec(frames2[frames2.length - 1].clipPath)?.[1] ?? "NaN");
            if (log.freeze !== null) {
              for (const a of viewAnimations()) {
                a.pause();
                a.currentTime = (log.freeze as number) * (ms as number);
              }
              log.frozen = true;
            }
            return;
          }
          if (++frames < 240 && root.getAttribute("data-theme-wipe") === "running") requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      } else if (!on && running) {
        running = false;
        log.ends++;
      }
    }).observe(root, { attributes: true, attributeFilter: ["data-theme-wipe"] });
  }, [WIPE_MS, freeze] as const);
}

const log = (page: Page) => page.evaluate(() => (window as Wiped).__wipes!);
/** Every started sweep has ended and the page holds none of its marks. */
const restingState = (page: Page) =>
  page.evaluate(() => {
    const l = (window as Wiped).__wipes!;
    const root = document.documentElement;
    return {
      done: l.ends === l.starts.length,
      attr: root.hasAttribute("data-theme-wipe"),
      // Nothing is left on <html> but the theme's own colours: no inline style from the sweep.
      props: [...root.style].filter((p) => p.startsWith("--wipe")).join(""),
      viewAnimations: document.getAnimations().filter((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? "").startsWith("::view-transition")).length,
    };
  });
const settledWipes = async (page: Page) => {
  await expect.poll(() => restingState(page), { timeout: 10_000 }).toEqual({ done: true, attr: false, props: "", viewAnimations: 0 });
};

const option = (dialog: Locator, id: string) => dialog.locator(`[data-theme-option="${id}"]`);
const themeId = (page: Page) => page.locator("html");

/** Chooses a theme by pressing its label and waits for the sweep to end. */
async function choose(page: Page, dialog: Locator, id: string) {
  // A change within 250 ms of the last one lands at once (wipe.ts RAPID_MS): leave that window first.
  await page.waitForTimeout(300);
  await option(dialog, id).click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", id);
  await settledWipes(page);
}

/** A screenshot read in CSS pixels: WebKit's screenshots are at 2x. */
function scaled(png: Buffer, cssWidth: number) {
  const p = decodePng(png);
  const k = p.width / cssWidth;
  return { at: (x: number, y: number): RGB => p.at(Math.min(Math.round(x * k), p.width - 1), Math.min(Math.round(y * k), p.height - 1)) };
}

const near = (a: number, b: number, by = 1.5) => Math.abs(a - b) <= by;
const dist = (a: RGB, b: RGB) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

test("every theme the app offers is revealed with the wipe, from the press that chose it", async ({ page }) => {
  test.setTimeout(240_000);
  await openApp(page);
  const dialog = await openThemePicker(page);
  const ids = await dialog.locator("input[name=theme]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(ids.length, "every built-in theme is a radio").toBeGreaterThanOrEqual(55);
  await watchWipes(page);
  const pairs = new Set<string>();
  let previous = await themeId(page).getAttribute("data-theme-id");
  let scheme = await themeId(page).getAttribute("data-theme");
  let wipes = 0;
  for (const id of ids) {
    if (id === previous) continue;
    await option(dialog, id).click();
    await expect(themeId(page)).toHaveAttribute("data-theme-id", id);
    await settledWipes(page);
    const l = await log(page);
    wipes++;
    expect(l.starts, `${id}: one sweep for one choice`).toHaveLength(wipes);
    const start = l.starts.at(-1)!;
    expect(start.animated, `${id}: the browser ran the sweep`).toBe(true);
    expect(start.from, `${id}: it started from the theme it replaced`).toBe(previous);
    expect(near(start.x, l.press!.x) && near(start.y, l.press!.y), `${id}: from the press at ${JSON.stringify(l.press)}, not ${start.x},${start.y}`).toBe(true);
    const next = (await themeId(page).getAttribute("data-theme"))!;
    pairs.add(`${scheme} to ${next}`);
    scheme = next;
    previous = id;
  }
  expect([...pairs].sort()).toEqual(["dark to dark", "dark to light", "light to dark", "light to light"]);
  expect(wipes).toBeGreaterThanOrEqual(ids.length - 1);
});

test("a custom theme loaded from a file sweeps from the Load button, and deleting it sweeps back", async ({ page }) => {
  await openApp(page);
  const settings = await openThemePicker(page);
  const colors = Object.fromEntries(
    ["paper", "sheet", "bar", "ink", "muted", "rule", "accent", "on-accent", "ok", "err", "warn", "syn-keyword", "syn-string", "syn-number", "syn-comment", "syn-def"].map((k, i) => [k, i % 2 ? "#f4f0e0" : "#1a1a24"]),
  );
  await watchWipes(page);
  const chooser = page.waitForEvent("filechooser");
  const load = settings.getByRole("button", { name: "Load theme file" });
  await load.click();
  await (await chooser).setFiles({ name: "t.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ name: "Wipe Night", scheme: "dark", colors })) });
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "custom:wipe night");
  await settledWipes(page);
  let l = await log(page);
  expect(l.starts).toHaveLength(1);
  expect(l.starts[0].animated).toBe(true);
  // The press on the button (Playwright presses its middle; a press older than a second would fall back to the button's centre).
  expect(near(l.starts[0].x, l.press!.x, 3) && near(l.starts[0].y, l.press!.y, 3), `from the Load button, not ${l.starts[0].x},${l.starts[0].y}`).toBe(true);
  // Deleting the chosen custom theme goes back to the default, with a sweep from the Delete button.
  await page.waitForTimeout(300);
  await settings.getByRole("button", { name: "Delete Wipe Night" }).click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "electric-blue");
  await settledWipes(page);
  l = await log(page);
  expect(l.starts).toHaveLength(2);
  expect(l.starts[1].animated).toBe(true);
});

test("nothing animates when nobody asked: first load, a saved theme, and the device changing its scheme", async ({ page }) => {
  // The observer is in place before any script of the page, so a sweep at load would be seen.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __loadWipes: string[] }).__loadWipes = seen;
    new MutationObserver(() => {
      if (document.documentElement.hasAttribute("data-theme-wipe")) seen.push(document.documentElement.dataset.themeId ?? "?");
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ["data-theme-wipe"] });
  });
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.setItem("codeeditor:theme", "dracula");
  });
  await openApp(page);
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "dracula");
  // "Match device": the default follows the system, and the system changes while the page is open.
  await page.evaluate(() => localStorage.setItem("codeeditor:theme", "electric-blue"));
  await openApp(page);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(themeId(page)).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(themeId(page)).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(themeId(page)).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => (window as unknown as { __loadWipes: string[] }).__loadWipes), "no sweep at load or on a device change").toEqual([]);
});

test("reduced motion: the theme changes at once and no sweep is started", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(page);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "reduced motion is on").toBe(true);
  const dialog = await openThemePicker(page);
  await watchWipes(page);
  // The page is painted inside the click: nothing waits for a frame.
  const sync = await option(dialog, "slate-dark").evaluate((el) => {
    (el.querySelector("input") as HTMLInputElement).click();
    return document.documentElement.dataset.themeId;
  });
  expect(sync).toBe("slate-dark");
  await option(dialog, "gruvbox-light").click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "gruvbox-light");
  await page.waitForTimeout(WIPE_MS + 200);
  expect((await log(page)).starts, "no sweep").toEqual([]);
  expect((await restingState(page)).viewAnimations).toBe(0);
});

test("a browser without view transitions changes the theme at once, exactly as before", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "startViewTransition", { value: undefined, configurable: true });
  });
  await openApp(page);
  expect(await page.evaluate(() => typeof document.startViewTransition), "the API is gone").toBe("undefined");
  const dialog = await openThemePicker(page);
  await watchWipes(page);
  const sync = await option(dialog, "slate-dark").evaluate((el) => {
    (el.querySelector("input") as HTMLInputElement).click();
    return document.documentElement.dataset.themeId;
  });
  expect(sync, "painted inside the click").toBe("slate-dark");
  await option(dialog, "nord").click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "nord");
  expect((await log(page)).starts).toEqual([]);
});

test("a quick run of arrow keys never queues sweeps: at most the first starts, the rest land at once, and the page ends clean on the last theme", async ({ page }) => {
  await openApp(page);
  const dialog = await openThemePicker(page);
  const ids = await dialog.locator("input[name=theme]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const start = ids.indexOf("electric-blue");
  await watchWipes(page);
  for (let i = 1; i <= 6; i++) await page.keyboard.press("ArrowRight");
  await expect(themeId(page)).toHaveAttribute("data-theme-id", ids[start + 6]);
  await expect(dialog.locator(`input[name=theme][value="${ids[start + 6]}"]`)).toBeFocused();
  await settledWipes(page);
  const l = await log(page);
  // The first press may start a sweep, which the second press skips: never more than one start, never a queue.
  expect(l.starts.length, "no queue of sweeps").toBeLessThanOrEqual(1);
  // Nothing was left half done: the saved choice and the painted theme agree.
  expect(await page.evaluate(() => localStorage.getItem("codeeditor:theme"))).toBe(ids[start + 6]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("codeeditor:theme-paint") ?? "{}").scheme)).toBe(await themeId(page).getAttribute("data-theme"));
  // And it still sweeps for the next choice that is not part of a run.
  await page.waitForTimeout(400);
  await option(dialog, "github-light").click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "github-light");
  await settledWipes(page);
  const after = await log(page);
  expect(after.starts.at(-1)!.animated).toBe(true);
});

test("arrow keys with a pause between them each sweep, from the middle of the option the key reached", async ({ page }) => {
  await openApp(page);
  const dialog = await openThemePicker(page);
  const ids = await dialog.locator("input[name=theme]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  const start = ids.indexOf("electric-blue");
  await watchWipes(page);
  for (const step of [1, 2]) {
    const box = (await option(dialog, ids[start + step]).boundingBox())!;
    await page.keyboard.press("ArrowRight");
    await expect(themeId(page)).toHaveAttribute("data-theme-id", ids[start + step]);
    await settledWipes(page);
    const l = await log(page);
    expect(l.starts, `press ${step}`).toHaveLength(step);
    const s = l.starts.at(-1)!;
    expect(s.animated).toBe(true);
    // A key has no pointer: the sweep starts at the middle of the option it reached.
    expect(near(s.x, box.x + box.width / 2, 3) && near(s.y, box.y + box.height / 2, 3), `from the option's middle (${box.x + box.width / 2},${box.y + box.height / 2}), not ${s.x},${s.y}`).toBe(true);
  }
});

test("the picker stays operable during a sweep: a second choice is taken, focus stays where the person put it, and the page ends on it", async ({ page, browserName }) => {
  await openApp(page);
  const dialog = await openThemePicker(page);
  await watchWipes(page);
  await option(dialog, "dracula").click();
  // Pressed while the first sweep is still running.
  await option(dialog, "github-light").click();
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "github-light");
  // Safari gives a radio no focus on a click, so the focus check is for the engines that do.
  if (browserName !== "webkit") await expect(dialog.locator('input[name=theme][value="github-light"]')).toBeFocused();
  await expect(dialog.locator('input[name=theme][value="github-light"]')).toBeChecked();
  // Focus is not taken by the sweep: it is inside the dialog, never moved to the page behind or to <body>.
  expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null || document.activeElement === document.body)).toBe(true);
  await settledWipes(page);
  expect(await page.evaluate(() => localStorage.getItem("codeeditor:theme"))).toBe("github-light");
});

test("typing is never blocked: right after a choice, Settings closes and the editor takes keys at once", async ({ page }) => {
  await openApp(page);
  await importFiles(page, [{ name: "main.py", text: "print(1)\n" }]);
  await openFromTree(page, "main.py");
  const dialog = await openThemePicker(page);
  await watchWipes(page);
  await option(dialog, "tokyo-night").click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const content = page.locator(".cm-content");
  await content.click();
  const began = Date.now();
  await page.keyboard.type("zzz", { delay: 20 });
  await expect(content).toContainText("zzz");
  expect(Date.now() - began, "typed within the time a sweep takes plus the click").toBeLessThan(WIPE_MS + 1500);
  await settledWipes(page);
  await expect(themeId(page)).toHaveAttribute("data-theme-id", "tokyo-night");
  // The caret and the typed text survived the sweep.
  expect(await content.evaluate((el) => (el as HTMLElement).innerText)).toContain("zzz");
});

test("the About page's own light and dark toggle sweeps from the toggle", async ({ page }) => {
  await openIn(page, "/about", "light");
  const toggle = page.locator("#lg-toggle");
  await expect(toggle).toBeVisible();
  await watchWipes(page);
  await toggle.click();
  await expect(themeId(page)).toHaveAttribute("data-theme", "dark");
  await settledWipes(page);
  let l = await log(page);
  expect(l.starts).toHaveLength(1);
  expect(l.starts[0].animated).toBe(true);
  expect(near(l.starts[0].x, l.press!.x) && near(l.starts[0].y, l.press!.y)).toBe(true);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.waitForTimeout(300);
  await toggle.click();
  await expect(themeId(page)).toHaveAttribute("data-theme", "light");
  await settledWipes(page);
  l = await log(page);
  expect(l.starts).toHaveLength(2);
});

// ---------------------------------------------------------------- frames, at two widths

const CASES = [
  { name: "dark-to-light", from: "dracula", to: "github-light" },
  { name: "light-to-dark", from: "gruvbox-light", to: "tokyo-night" },
  { name: "dark-to-dark-blue", from: "electric-blue-dark", to: "dracula" },
  { name: "dark-to-dark-warm", from: "slate-dark", to: "gruvbox-dark" },
] as const;

for (const vp of [{ name: "1440", width: 1440, height: 900 }, { name: "390", width: 390, height: 844 }]) {
  test.describe(`frames at ${vp.name} wide`, () => {
    for (const c of CASES) {
      test(`${c.name}: at half way the new theme fills the circle round the press and the old one still fills the far corner, Settings and its backdrop on top`, async ({ page }, info) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await openApp(page);
        const dialog = await openThemePicker(page);
        await watchWipes(page);
        await choose(page, dialog, c.from);
        const dir = join(FRAMES, `${info.project.name}-${vp.name}-${c.name}`);
        mkdirSync(dir, { recursive: true });
        // Resting, before.
        const before = scaled(await page.screenshot({ path: join(dir, "0-before.png") }), vp.width);
        await page.mouse.move(2, 2);
        const taken: Record<string, ReturnType<typeof scaled>> = {};
        const clips: Record<string, string> = {};
        let press = { x: 0, y: 0 };
        for (const [label, progress] of [["1-quarter", 0.25], ["2-half", 0.5], ["3-three-quarters", 0.75]] as const) {
          // Back to the first theme, then sweep to the second and hold at `progress`.
          if (label !== "1-quarter") await choose(page, dialog, c.from);
          await page.mouse.move(2, 2);
          await page.evaluate((p) => {
            const l = (window as Wiped).__wipes!;
            l.freeze = p;
            l.frozen = false;
          }, progress);
          await option(dialog, c.to).click();
          await page.waitForFunction(() => (window as Wiped).__wipes!.frozen, undefined, { timeout: 10_000 }).catch(async (e: Error) => {
            throw new Error(`${label}: the sweep never held at ${progress}; log ${JSON.stringify(await log(page))}; ${e.message}`);
          });
          press = (await log(page)).press!;
          clips[label] = await page.evaluate(() => getComputedStyle(document.documentElement, "::view-transition-new(root)").clipPath);
          const png = await page.screenshot({ path: join(dir, `${label}.png`) });
          taken[label] = scaled(png, vp.width);
          // Release: finish the held animations and let the sweep end.
          await page.evaluate(() => {
            const l = (window as Wiped).__wipes!;
            l.freeze = null;
            for (const a of document.getAnimations()) if (((a.effect as KeyframeEffect | null)?.pseudoElement ?? "").startsWith("::view-transition")) a.finish();
          });
          await expect(themeId(page)).toHaveAttribute("data-theme-id", c.to);
          await settledWipes(page);
        }
        await page.mouse.move(press.x, press.y);
        const after = scaled(await page.screenshot({ path: join(dir, "4-after.png") }), vp.width);
        const x = Math.round(press.x);
        const y = Math.round(press.y);
        const farX = x < vp.width / 2 ? vp.width - 3 : 3;
        const farY = y < vp.height / 2 ? vp.height - 3 : 3;
        // The held circle, from its computed style (every engine): round the press, holding the press but
        // not the far corner at half way, and growing.
        const circle = (label: string) => {
          const m = /^circle\(([\d.]+)px at ([\d.]+)px ([\d.]+)px\)$/.exec(clips[label] ?? "");
          expect(m, `${label}: the new picture is clipped to a circle, not ${clips[label]}`).not.toBeNull();
          return { r: parseFloat(m![1]), x: parseFloat(m![2]), y: parseFloat(m![3]) };
        };
        const [quarter, mid, three] = [circle("1-quarter"), circle("2-half"), circle("3-three-quarters")];
        expect(near(mid.x, press.x) && near(mid.y, press.y), `centred on the press ${JSON.stringify(press)}, not ${mid.x},${mid.y}`).toBe(true);
        expect(mid.r, "the press is inside the circle at half way").toBeGreaterThan(8);
        expect(Math.hypot(farX - mid.x, farY - mid.y), "the far corner is outside it").toBeGreaterThan(mid.r);
        expect(quarter.r < mid.r && mid.r < three.r, `the circle grows: ${quarter.r}, ${mid.r}, ${three.r}`).toBe(true);
        // Playwright's Firefox screenshots draw the live page, not the view transition's pictures (a probe
        // in Firefox 1.66.1, 2026-12-29: a new picture held at opacity 0, and one clipped to a 100 px
        // circle whose computed clip-path said so, both came out as the whole new page). The pixels below
        // are checked where a screenshot shows the sweep.
        if (info.project.name === "firefox") return;
        const half = taken["2-half"];
        // Two themes can share a colour at one pixel (a hovered label's ground): sample, near the press and near
        // the far corner, the pixel where the old and the new theme differ most. The pressed radio itself is left
        // out: the sweep's overlay takes the pointer, so the radio can lose its hover shade before the new picture
        // is taken, while the last screenshot has it hovered (CI run 52980177674, chromium: the sample landed on
        // the radio, half way Dracula's accent, after it the lighter hover shade).
        const radio = (await option(dialog, c.to).locator("input").boundingBox())!;
        const onRadio = (px: number, py: number) =>
          px >= radio.x - 2 && px <= radio.x + radio.width + 2 && py >= radio.y - 2 && py <= radio.y + radio.height + 2;
        const sharpest = (cx: number, cy: number) => {
          let best = { x: cx, y: cy, d: -1 };
          for (let dy = -32; dy <= 32; dy += 8) {
            for (let dx = -32; dx <= 32; dx += 8) {
              const px = Math.min(Math.max(cx + dx, 0), vp.width - 1);
              const py = Math.min(Math.max(cy + dy, 0), vp.height - 1);
              if (onRadio(px, py)) continue;
              const d = dist(before.at(px, py), after.at(px, py));
              if (d > best.d) best = { x: px, y: py, d };
            }
          }
          return best;
        };
        const near1 = sharpest(x, y);
        const far1 = sharpest(farX, farY);
        const report = {
          press, near: near1, far: far1,
          atNear: { before: before.at(near1.x, near1.y), half: half.at(near1.x, near1.y), after: after.at(near1.x, near1.y) },
          atFar: { before: before.at(far1.x, far1.y), half: half.at(far1.x, far1.y), after: after.at(far1.x, far1.y) },
        };
        writeFileSync(join(dir, "pixels.json"), JSON.stringify(report, null, 2));
        // Near the press is inside the circle at half way: it already shows the new theme.
        expect(near1.d, "the two themes differ near the press, so the check can fail").toBeGreaterThan(12);
        expect(dist(half.at(near1.x, near1.y), after.at(near1.x, near1.y)), `near the press ${JSON.stringify(report.atNear)}`).toBeLessThanOrEqual(12);
        // Near the far corner is outside it: still the old theme (the dialog's backdrop is over both).
        expect(far1.d, "the two themes differ near the far corner too").toBeGreaterThan(12);
        expect(dist(half.at(far1.x, far1.y), before.at(far1.x, far1.y)), `near the far corner ${JSON.stringify(report.atFar)}`).toBeLessThanOrEqual(12);
        // The quarter frame holds less of the new theme than the three-quarter one: the circle grows.
        const bigger = (p: ReturnType<typeof scaled>) => {
          let n = 0;
          for (let gy = 4; gy < vp.height; gy += 40) for (let gx = 4; gx < vp.width; gx += 40) if (dist(p.at(gx, gy), after.at(gx, gy)) <= 12) n++;
          return n;
        };
        expect(bigger(taken["3-three-quarters"]), "the circle grows").toBeGreaterThan(bigger(taken["1-quarter"]));
      });
    }
  });
}
