// Records the About page's launch video from the real app: 23 seconds, 1280 x 720, 30 frames a
// second, no sound, in light and in dark. Six scenes, every word on screen: write code, run it, the
// flowchart beside the code, a box and its line, the phone, and the end card.
//
// How: Playwright drives a production build (the footage is screenshots of the app at rest, at 2x,
// so a zoom stays sharp), a small page composes each frame (title, window, camera, pointer), and
// ffmpeg encodes H.264. Writes public/media/launch-<version>[-dark].<sha256 first 8>.mp4 and a
// poster each, removes the older launch files, and prints the names to put in about.html.
//
// Run (needs ffmpeg on the PATH):
//   npm run build && npx vite preview --port 4173 --strictPort &
//   node scripts/make-launch-video.mjs            (ORIGIN=http://localhost:4173 by default)
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ORIGIN = process.env.ORIGIN ?? "http://localhost:4173";
const VERSION = JSON.parse(readFileSync("package.json", "utf8")).version;
const MEDIA = "public/media";
const FPS = 30;
const FRAMES = 23 * FPS;
const REVEAL_STEPS = 30;

const HELLO = ['name = "Abhinesh"', 'print(f"Hello, {name}")'];
const GRADES = `#include <stdio.h>
char grade(int score) {
    if (score >= 90) return 'A';
    else if (score >= 75) return 'B';
    return 'C';
}
int main(void) {
    int n, score;
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        scanf("%d", &score);
        if (score < 0) continue;
        printf("%c", grade(score));
    }
    return 0;
}
`;

// The About page's own palette (src/styles/about-tokens.css): the film sits on the same ground.
const LOOK = {
  light: { ground: "#f4f5fa", a: "#c7d6ff", b: "#f8d3e6", text: "#111114", muted: "#55555f", pulse: "#2f5fe8", onPulse: "#ffffff", ink: "#2448c7", ring: "rgb(17 20 33 / 0.12)", shade: "rgb(20 30 80 / 0.22)", bezel: "#15161c" },
  dark: { ground: "#0b0c11", a: "#16296b", b: "#45102f", text: "#f2f2f5", muted: "#a0a0ac", pulse: "#5b8cff", onPulse: "#0c0c0e", ink: "#7fa6ff", ring: "rgb(200 210 255 / 0.16)", shade: "rgb(0 0 0 / 0.6)", bezel: "#2a2c36" },
};

const centre = (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

async function ready(page) {
  await page.goto(ORIGIN + "/");
  await page.locator(".workbench:not([data-state=loading])").waitFor();
  // The suggestion list opens at a moment that differs from take to take: left out of the film.
  await page.addStyleTag({ content: ".cm-tooltip-autocomplete { display: none !important; }" });
}

async function importFiles(page, files) {
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#file-actions").click();
  await page.getByRole("menuitem", { name: "Import files" }).click();
  await (await chooser).setFiles(files.map((f) => ({ name: f.name, mimeType: "text/plain", buffer: Buffer.from(f.text) })));
  await page.locator('button[aria-label="Dismiss notice"]').first().click({ timeout: 5000 }).catch(() => {});
}

const openFile = async (page, name) => {
  await page.locator(`.tree [role=treeitem][data-path="${name}"] > .tree-row`).click();
  await page.locator(`.cm-content[aria-label="Code editor, ${name}"]`).waitFor();
};

/** The desktop footage: typing, the run, the chart's reveal and the box's click. */
async function desktop(browser, scheme, dir) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce" });
  const page = await context.newPage();
  const shot = (name) => page.screenshot({ path: join(dir, `${name}.png`) });
  const meta = {};
  await ready(page);
  await importFiles(page, [{ name: "hello.py", text: "\n" }, { name: "grades.c", text: GRADES }]);
  await openFile(page, "hello.py");
  await page.getByRole("button", { name: "Hide flowchart" }).click();
  const editor = page.locator('.cm-content[aria-label="Code editor, hello.py"]');
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.mouse.move(640, 700);
  await page.waitForTimeout(600);

  // Scene 1: the program types itself in, one key a frame pair.
  let typed = 0;
  await shot(`type-${String(typed).padStart(3, "0")}`);
  for (const [i, line] of HELLO.entries()) {
    if (i > 0) await page.keyboard.press("ArrowDown");
    for (const ch of line) {
      await page.keyboard.type(ch);
      await page.waitForTimeout(40);
      await shot(`type-${String(++typed).padStart(3, "0")}`);
    }
  }
  const text = (await editor.innerText()).trim().split("\n").map((l) => l.trimEnd());
  if (text.join("\n") !== HELLO.join("\n")) throw new Error(`the editor holds ${JSON.stringify(text)}, not the program`);
  meta.typed = typed;

  // Scene 2: Run, and the output.
  const run = page.locator("#run-button");
  meta.run = centre(await run.boundingBox());
  await page.mouse.move(meta.run.x, meta.run.y);
  await page.waitForTimeout(150);
  await shot("run-hover");
  await run.click();
  await shot("run-busy");
  await page.locator("#console").getByText("Hello, Abhinesh").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(400);
  await shot("run-done");
  meta.output = centre(await page.locator("#console").getByText("Hello, Abhinesh").boundingBox());
  // The output panel grows when a run ends, which moves Run up: the pointer follows it.
  meta.runAfter = centre(await run.boundingBox());

  // Scene 3: the C program and its chart, revealed from Start down.
  await openFile(page, "grades.c");
  await page.locator("#chart-toggle").click();
  const svg = page.locator("#chart-board .fc-stage svg").first();
  await svg.waitFor({ timeout: 60_000 });
  await page.mouse.move(640, 700);
  await page.waitForTimeout(1500);
  for (let i = 0; i <= REVEAL_STEPS; i++) {
    await svg.evaluate((el, hidden) => (el.style.clipPath = hidden > 0 ? `inset(0 0 ${hidden}% 0)` : ""), 100 - (i / REVEAL_STEPS) * 100);
    await shot(`chart-${String(i).padStart(2, "0")}`);
  }

  // Scene 4: a decision box is pressed, and its line lights.
  const box = page.locator("#chart-board g[data-node]").filter({ hasText: "score < 0" }).first();
  meta.box = centre(await box.boundingBox());
  await page.mouse.move(meta.box.x, meta.box.y);
  await page.waitForTimeout(150);
  await shot("box-hover");
  await page.mouse.click(meta.box.x, meta.box.y);
  await page.waitForTimeout(500);
  await shot("box-done");
  meta.line = centre(await page.locator(".cm-activeLine").first().boundingBox());
  await context.close();
  return meta;
}

/** The phone footage: the code, then the same file's chart. */
async function phone(browser, scheme, dir) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: scheme, reducedMotion: "reduce" });
  const page = await context.newPage();
  await ready(page);
  await page.locator(".drawer-toggle").click();
  await importFiles(page, [{ name: "grades.c", text: GRADES }]);
  await openFile(page, "grades.c");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(dir, "phone-code.png") });
  const toChart = page.locator(".view-bar").getByRole("tab", { name: "Flowchart" }).or(page.locator(".view-bar").getByRole("button", { name: "Flowchart" })).first();
  const tap = centre(await toChart.boundingBox());
  await toChart.click();
  await page.locator(".fc-stage svg").first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(dir, "phone-chart.png") });
  await context.close();
  return { tap };
}

const fontFace = (family, file, weight) => `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${pathToFileURL(resolve(file)).href}") format("woff2"); }`;

/** The page that draws one frame: window.render(f) for f in 0..FRAMES-1. */
function composition(scheme, meta) {
  const c = LOOK[scheme];
  const mark = readFileSync("public/icons/mark-v2.svg", "utf8");
  return `<!doctype html><meta charset="utf-8"><style>
${fontFace("Archivo", "node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2", "100 900")}
${fontFace("TASA Orbiter", "node_modules/@fontsource-variable/tasa-orbiter/files/tasa-orbiter-latin-wght-normal.woff2", "400 800")}
${fontFace("Geist Mono", "src/styles/fonts/geist-mono-1.8.2-latin-wght-normal.woff2", "100 900")}
* { box-sizing: border-box; }
html, body { margin: 0; width: 1280px; height: 720px; overflow: hidden; background: ${c.ground}; color: ${c.text}; font-family: "Archivo", sans-serif; }
.light { position: absolute; border-radius: 50%; }
.la { right: -180px; bottom: -240px; width: 1080px; height: 700px; background: radial-gradient(${c.a} 25%, transparent 71%); }
.lb { left: -200px; top: -200px; width: 800px; height: 540px; background: radial-gradient(${c.b} 21%, transparent 71%); }
#title { position: absolute; left: 114px; top: 26px; font-size: 34px; font-weight: 800; letter-spacing: -0.035em; line-height: 1.1; }
#sub { position: absolute; left: 114px; top: 70px; font-size: 17px; color: ${c.muted}; }
#win { position: absolute; left: 114px; top: 112px; width: 1052px; height: 592px; overflow: hidden; border-radius: 14px; box-shadow: 0 0 0 1px ${c.ring}, 0 30px 60px -24px ${c.shade}; background: ${c.ground}; }
.cam { position: absolute; left: 0; top: 0; width: 1052px; height: 592px; transform-origin: 0 0; }
.cam img { position: absolute; left: 0; top: 0; width: 1052px; height: 592px; }
#cursor { position: absolute; width: 22px; height: 22px; transform-origin: 0 0; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.35)); }
#phone { position: absolute; left: 50%; top: 122px; width: 270px; height: 572px; margin-left: -135px; padding: 7px; border-radius: 36px; background: ${c.bezel}; box-shadow: 0 0 0 1px ${c.ring}, 0 30px 60px -24px ${c.shade}; }
#phone .screen { position: relative; width: 100%; height: 100%; overflow: hidden; border-radius: 29px; }
#phone img { position: absolute; inset: 0; width: 100%; height: 100%; }
#tap { position: absolute; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%; background: ${c.pulse}; }
#brand { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }
#brand .mark svg { display: block; width: 72px; height: 72px; }
#brand .name { font-size: 54px; font-weight: 700; letter-spacing: -0.03em; }
#brand .name b { font-family: "TASA Orbiter", sans-serif; font-weight: 700; color: ${c.ink}; }
#brand .row { display: flex; align-items: center; gap: 18px; margin-top: 6px; }
#brand .btn { padding: 12px 20px; border-radius: 9px; background: ${c.pulse}; color: ${c.onPulse}; font-size: 18px; font-weight: 600; }
#brand .addr { min-width: 252px; font: 500 17px "Geist Mono", monospace; color: ${c.text}; }
</style>
<div class="light la"></div><div class="light lb"></div>
<div id="title"></div><div id="sub"></div>
<div id="win"><div class="cam" id="camB"><img id="imgB"></div><div class="cam" id="camA"><img id="imgA"><img id="imgA2">
  <svg id="cursor" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13 19.3 L10 13 L16 13 Z" fill="#111" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg></div></div>
<div id="phone"><div class="screen"><img id="ph1"><img id="ph2"><div id="tap"></div></div></div>
<div id="brand"><div class="mark">${mark}</div><div class="name">Exec<b>Flow</b></div><div class="row"><span class="btn">Open the editor</span><span class="addr" id="addr"></span></div></div>
<script>
const M = ${JSON.stringify(meta)};
const K = 1052 / 1280, W = 1052, H = 592, STEPS = ${REVEAL_STEPS};
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const t01 = (f, a, b) => clamp((f - a) / (b - a), 0, 1);
const io = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const out = (t) => 1 - Math.pow(1 - t, 3);
const mix = (a, b, t) => a + (b - a) * t;
const pad = (n, w) => String(n).padStart(w, "0");
// A camera: zoom z with the footage point (x, y) held at the window's centre, kept inside the frame.
const cam = (z, x, y) => ({ z, tx: clamp(W / 2 - x * K * z, W - W * z, 0), ty: clamp(H / 2 - y * K * z, H - H * z, 0) });
const camMix = (a, b, t) => ({ z: mix(a.z, b.z, t), tx: mix(a.tx, b.tx, t), ty: mix(a.ty, b.ty, t) });
const WIDE = cam(1, 640, 360);
const RUN = cam(1.6, M.run.x + 270, (Math.min(M.run.y, M.runAfter.y) + Math.max(M.run.y, M.output.y)) / 2);
const BOX = cam(1.22, (M.box.x + M.line.x) / 2 + 80, (M.box.y + M.line.y) / 2);
const ADDRESS = "execflow.abhinesh.codes";
const SCENES = [
  { from: 0, title: "Write code.", sub: "" },
  { from: 135, title: "Run it. Right in the browser.", sub: "Nothing to install." },
  { from: 270, title: "See how it flows.", sub: "The flowchart is drawn beside the code." },
  { from: 420, title: "Every box is a line of your code.", sub: "" },
  { from: 525, title: "On your phone too.", sub: "Run sits in reach of your thumb." },
  { from: 615, title: "", sub: "" },
];
/** What the window shows at frame f: the picture, the camera and the pointer. */
function windowAt(f) {
  if (f < 135) return { img: "type-" + pad(clamp(Math.floor((f - 12) / 2), 0, M.typed), 3), cam: WIDE, cursor: null };
  if (f < 270) {
    const c = camMix(WIDE, RUN, io(t01(f, 135, 170)));
    const t = io(t01(f, 142, 174));
    // To Run, a press, then (as the panel opens) down to the line the program printed.
    const read = io(t01(f, 200, 232));
    const cursor = f < 194
      ? { x: mix(700, M.run.x, t), y: mix(330, M.run.y + 4, t), press: f >= 178 && f < 184 }
      : { x: mix(M.runAfter.x, M.output.x + 90, read), y: mix(M.runAfter.y + 4, M.output.y + 6, read), press: false };
    return { img: f < 170 ? "type-" + pad(M.typed, 3) : f < 180 ? "run-hover" : f < 194 ? "run-busy" : "run-done", cam: c, cursor };
  }
  if (f < 420) return { img: "chart-" + pad(clamp(Math.round(((f - 284) / 90) * STEPS), 0, STEPS), 2), cam: WIDE, cursor: null };
  const c = camMix(WIDE, BOX, io(t01(f, 424, 462)));
  const t = io(t01(f, 430, 464));
  const cursor = { x: mix(M.box.x - 260, M.box.x, t), y: mix(M.box.y - 170, M.box.y + 3, t), press: f >= 468 && f < 474 };
  return { img: f < 462 ? "chart-" + pad(STEPS, 2) : f < 471 ? "box-hover" : "box-done", cam: c, cursor };
}
const place = (el, c) => (el.style.transform = "translate(" + c.tx + "px," + c.ty + "px) scale(" + c.z + ")");
window.render = async (f) => {
  const si = SCENES.findLastIndex((s) => f >= s.from), scene = SCENES[si], since = f - scene.from;
  const enter = out(t01(since, 0, 10));
  for (const [id, text] of [["title", scene.title], ["sub", scene.sub]]) {
    $(id).textContent = text;
    $(id).style.opacity = enter;
    $(id).style.transform = "translateY(" + (1 - enter) * 8 + "px)";
  }
  const inWindow = si < 4, inPhone = si === 4, inBrand = si === 5;
  $("win").style.display = inWindow ? "" : "none";
  $("phone").style.display = inPhone ? "" : "none";
  $("brand").style.display = inBrand ? "" : "none";
  if (inWindow) {
    const now = windowAt(f);
    $("imgA").src = now.img + ".png";
    $("imgA2").style.display = "none";
    place($("camA"), now.cam);
    // A scene opens by dissolving from the last picture of the one before it.
    const fade = si > 0 && since < 8 ? 1 - since / 8 : 0;
    $("camB").style.display = fade > 0 ? "" : "none";
    $("camA").style.opacity = fade > 0 ? 1 - fade : 1;
    if (fade > 0) {
      const before = windowAt(scene.from - 1);
      $("imgB").src = before.img + ".png";
      place($("camB"), before.cam);
    }
    const cur = $("cursor");
    cur.style.display = now.cursor ? "" : "none";
    if (now.cursor) {
      cur.style.left = now.cursor.x * K + "px";
      cur.style.top = now.cursor.y * K + "px";
      cur.style.transform = "scale(" + (now.cursor.press ? 0.86 : 1) / now.cam.z + ")";
    }
  }
  if (inPhone) {
    $("ph1").src = "phone-code.png";
    $("ph2").src = "phone-chart.png";
    $("ph2").style.opacity = t01(f, 563, 571);
    const tap = t01(f, 552, 566);
    $("tap").style.display = tap > 0 && tap < 1 ? "" : "none";
    $("tap").style.left = (M.tap.x / 390) * 100 + "%";
    $("tap").style.top = (M.tap.y / 844) * 100 + "%";
    $("tap").style.opacity = 0.45 * (1 - tap);
    $("tap").style.transform = "scale(" + mix(0.5, 1.5, out(tap)) + ")";
    $("phone").style.opacity = enter;
    $("phone").style.transform = "translateY(" + (1 - enter) * 12 + "px)";
  }
  if (inBrand) {
    const arrive = out(t01(since, 0, 14));
    $("brand").style.opacity = arrive;
    $("brand").style.transform = "scale(" + mix(0.96, 1, arrive) + ")";
    $("addr").textContent = ADDRESS.slice(0, Math.round(t01(f, 632, 664) * ADDRESS.length));
  }
  await Promise.all([...document.images].filter((i) => i.offsetParent !== null).map((i) => i.decode().catch(() => undefined)));
};
</script>`;
}

const sha8 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 8);

async function film(browser, scheme) {
  const dir = mkdtempSync(join(tmpdir(), `launch-${scheme}-`));
  const frames = join(dir, "frames");
  mkdirSync(frames);
  const meta = { ...(await desktop(browser, scheme, dir)), ...(await phone(browser, scheme, dir)) };
  writeFileSync(join(dir, "compose.html"), composition(scheme, meta));
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(join(dir, "compose.html")).href);
  await page.evaluate(() => document.fonts.ready);
  for (let f = 0; f < FRAMES; f++) {
    await page.evaluate((f) => window.render(f), f);
    await page.screenshot({ path: join(frames, `${String(f).padStart(4, "0")}.png`) });
  }
  await page.close();
  const suffix = scheme === "dark" ? "-dark" : "";
  const mp4 = join(dir, "out.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(FPS), "-i", join(frames, "%04d.png"), "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-preset", "veryslow", "-crf", process.env.CRF ?? "27", "-movflags", "+faststart", "-an", mp4]);
  const poster = join(dir, "poster.webp");
  // The poster is the chart beside its code, fully drawn (frame 410).
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", join(frames, "0410.png"), "-c:v", "libwebp", "-quality", "82", poster]);
  const names = {
    video: `launch-${VERSION}${suffix}.${sha8(mp4)}.mp4`,
    poster: `launch-${VERSION}${suffix ? "-dark-poster" : "-poster"}.${sha8(poster)}.webp`,
  };
  writeFileSync(join(MEDIA, names.video), readFileSync(mp4));
  writeFileSync(join(MEDIA, names.poster), readFileSync(poster));
  if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true });
  else console.log(`${scheme}: working files kept in ${dir}`);
  return names;
}

const before = readdirSync(MEDIA).filter((n) => n.startsWith("launch-"));
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const made = { light: await film(browser, "light"), dark: await film(browser, "dark") };
await browser.close();
const kept = new Set(Object.values(made).flatMap((n) => [n.video, n.poster]));
for (const name of before) if (!kept.has(name)) rmSync(join(MEDIA, name));
console.log(JSON.stringify(made, null, 2));
console.log("Set these four names on the <video> in about.html (data-src, data-poster, data-src-dark, data-poster-dark) and on its download link.");
