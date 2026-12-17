// Profiles (2026-12-15): Learner, the default, is ExecFlow as it was; Developer also shows the
// developer-only options. The choice heads Settings; a switch never resets what the person changed
// (src/ui/settings.ts createSettingsStore), and settings saved by 0.37.0 read unchanged.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, openApp, reloadApp, settled, test } from "./helpers";

test.use({ serviceWorkers: "block" });

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** A settings entry exactly as 0.37.0 wrote it: every key, some changed by the person. */
const SAVED_0_37 = {
  codeSize: 18, lineWrapping: true, suggestOnTyping: true, enterAcceptsTop: true, timeLimitS: 30, outputLimitK: 512,
  cStd: "c17", cxxStd: "c++17", opt: "2", wall: true, wextra: true, autoSync: false,
};

async function openSettings(page: Page) {
  await page.locator("#settings-button").click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("codeeditor:settings") ?? "{}") as Record<string, unknown>);

test("Settings starts with the profile: Learner chosen, each choice with one plain sentence, and nothing for developers shown", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  const dialog = await openSettings(page);
  const nav = dialog.getByRole("navigation", { name: "Settings sections" });
  await expect(nav.getByRole("button").first()).toHaveText("Profile");
  // The first section of the pane is the profile, above the themes.
  await expect(dialog.locator(".settings-section").first()).toHaveAttribute("id", "settings-profile");
  const group = dialog.getByRole("group", { name: "Profile" });
  const learner = group.getByRole("radio", { name: "Learner" });
  const developer = group.getByRole("radio", { name: "Developer" });
  await expect(learner).toBeChecked();
  await expect(developer).not.toBeChecked();
  for (const radio of [learner, developer]) {
    const description = (await radio.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby")!)?.textContent)) ?? "";
    // One sentence: a single full stop, at the end.
    expect(description, "a plain sentence").toMatch(/^[A-Z][^.]+\.$/);
    await expect(radio).toHaveAccessibleDescription(description);
  }
  // Under Learner every developer-only row is hidden (so out of the Tab order and the tree).
  for (const row of await dialog.locator("[data-developer]").all()) await expect(row).toBeHidden();
  await settled(page);
  const axe = await new AxeBuilder({ page }).include("dialog#settings").withTags(AXE_TAGS).analyze();
  expect(axe.violations.map((v) => `${v.id} x${v.nodes.length}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`)).toEqual([]);
});

test("settings saved by 0.37.0 open unchanged as Learner, and are stored again unchanged", async ({ page }) => {
  await openApp(page);
  await page.evaluate((saved) => localStorage.setItem("codeeditor:settings", JSON.stringify(saved)), SAVED_0_37);
  await reloadApp(page);
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("radio", { name: "Learner" })).toBeChecked();
  await expect(dialog.getByRole("spinbutton", { name: "Code font size (px)" })).toHaveValue("18");
  await expect(dialog.getByRole("switch", { name: "Wrap long lines" })).toBeChecked();
  await expect(dialog.getByRole("spinbutton", { name: "Time limit (seconds)" })).toHaveValue("30");
  await expect(dialog.getByRole("combobox", { name: "C standard" })).toHaveValue("c17");
  await expect(dialog.getByRole("switch", { name: "-Wextra (more warnings)" })).toBeChecked();
  await expect(dialog.getByRole("switch", { name: "Sync automatically" })).not.toBeChecked();
  expect(await page.locator("#app").evaluate((el) => getComputedStyle(el).getPropertyValue("--code-size").trim())).toBe("18px");
  // A change elsewhere writes the entry again: the old values are all still there.
  await dialog.getByRole("switch", { name: "Suggestions while typing" }).click();
  expect(await stored(page)).toMatchObject({ ...SAVED_0_37, suggestOnTyping: false, profile: "learner" });
});

test("switching to Developer and back keeps every setting the person changed, and the choice is kept", async ({ page }) => {
  await openApp(page);
  let dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Larger code font" }).click();
  await dialog.getByRole("switch", { name: "-Wextra (more warnings)" }).click();
  // By keyboard, as in any radio group: an arrow key chooses the next option.
  await dialog.getByRole("radio", { name: "Learner" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("radio", { name: "Developer" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Developer" })).toBeFocused();
  expect(await stored(page)).toMatchObject({ profile: "developer", codeSize: 16, wextra: true });
  await expect(dialog.getByRole("spinbutton", { name: "Code font size (px)" })).toHaveValue("16");
  await expect(dialog.getByRole("switch", { name: "-Wextra (more warnings)" })).toBeChecked();
  // Kept across a reload.
  await page.keyboard.press("Escape");
  await reloadApp(page);
  dialog = await openSettings(page);
  await expect(dialog.getByRole("radio", { name: "Developer" })).toBeChecked();
  // And back: still the person's values.
  await dialog.getByRole("radio", { name: "Learner" }).check();
  expect(await stored(page)).toMatchObject({ profile: "learner", codeSize: 16, wextra: true });
  await expect(dialog.getByRole("spinbutton", { name: "Code font size (px)" })).toHaveValue("16");
  expect(await page.locator("#app").evaluate((el) => getComputedStyle(el).getPropertyValue("--code-size").trim())).toBe("16px");
});

test("an unknown profile in storage opens as Learner", async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => localStorage.setItem("codeeditor:settings", JSON.stringify({ profile: "wizard", codeSize: 17 })));
  await reloadApp(page);
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("radio", { name: "Learner" })).toBeChecked();
  await expect(dialog.getByRole("spinbutton", { name: "Code font size (px)" })).toHaveValue("17");
});
