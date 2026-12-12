// Quick visual check: node scripts/look.mjs <outdir> [w h]
import { chromium } from "@playwright/test";
const out = process.argv[2], w = +(process.argv[3] || 1280), h = +(process.argv[4] || 720);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
const errs = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errs.push(m.type() + ": " + m.text()); });
page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
await page.goto("http://localhost:5201/?seed=4242");
await page.waitForFunction(() => window.__CR, null, { timeout: 20000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: `${out}/menu.png` });
for (const m of ["classic", "deep", "royale"]) {
  await page.evaluate((m) => window.__CR.start(m, 4242), m);
  await page.keyboard.down("KeyD"); await page.waitForTimeout(900); await page.keyboard.up("KeyD");
  await page.keyboard.down("KeyS"); await page.waitForTimeout(700); await page.keyboard.up("KeyS");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${out}/${m}.png` });
  console.log(m, JSON.stringify(await page.evaluate(() => [window.__CR.state(), window.__CR.perf()])));
}
console.log("errors:", errs.length ? errs.join("\n") : "none");
await browser.close();
