// Mine Wars screenshots for docs/screenshots/mine-wars/ (needs the dev server on 5201):
//   node scripts/shots-mw.mjs
// desktop 1280x720, phone portrait 390x844, phone landscape 844x390.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";
const out = "docs/screenshots/mine-wars";
mkdirSync(out, { recursive: true });
const views = [
  ["desktop", 1280, 720, 1, false],
  ["portrait", 390, 844, 3, true],
  ["landscape", 844, 390, 3, true],
];
const browser = await chromium.launch({ args: ["--use-gl=angle", "--enable-unsafe-swiftshader"] });
const errors = [];
for (const [name, w, h, dpr, touch] of views) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, hasTouch: touch, isMobile: touch });
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  const cr = (fn, ...a) => page.evaluate(([f, a]) => window.__CR[f](...a), [fn, a]);
  const shot = (s) => page.screenshot({ path: `${out}/${name}-${s}.png` });
  await page.goto("http://localhost:5201/?seed=4242");
  await page.waitForFunction(() => window.__CR, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
  await shot("1-menu");
  await cr("profPick"); await page.waitForTimeout(400);
  await shot("2-profession");
  await cr("startMineWars", "sapper", 4242, "normal");
  await cr("fastForward", 60 * 150);
  await cr("autopilot", true);
  await page.waitForTimeout(2500);
  await shot("3-mid-match");
  await cr("autopilot", false);
  await cr("stageFight");
  await page.keyboard.down("j"); await page.waitForTimeout(700); await page.keyboard.up("j");
  await page.keyboard.press("k"); await page.waitForTimeout(450);
  await shot("4-fight");
  await page.waitForTimeout(6000);
  await cr("grantDeposit", 400);
  await cr("teleport", 5.5, 17.5);
  await page.waitForTimeout(300);
  await cr("shop", true); await page.waitForTimeout(400);
  await shot("5-shop");
  await cr("shop", false);
  const left = (await cr("state")).secondsLeft;
  await cr("fastForward", Math.max(0, Math.round((left - 80) * 60)));
  await cr("autopilot", true);
  await page.waitForFunction(() => window.__CR.state().alive, null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  await shot("6-frenzy");
  await cr("fastForward", 60 * 100);
  await page.waitForFunction(() => document.body.dataset.screen === "results", null, { timeout: 15000 });
  await page.waitForTimeout(900);
  await shot("7-results");
  console.log(name, JSON.stringify(await cr("state")));
  await page.close();
}
console.log("errors:", errors.length ? errors.join("\n") : "none");
await browser.close();
