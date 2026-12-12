import { test, expect, type Page } from "@playwright/test";

declare global { interface Window { __CR: any } }

const SHOTS = "docs/screenshots";
const MODES = ["classic", "deep", "royale"] as const;

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  return errors;
}
async function boot(page: Page, seed = 4242) {
  await page.goto(`/?seed=${seed}`);
  await page.waitForFunction(() => !!window.__CR, null, { timeout: 30_000 });
  await expect(page.locator(".menu")).toBeVisible();
}
const state = (page: Page) => page.evaluate(() => window.__CR.state());
const perf = (page: Page) => page.evaluate(() => window.__CR.perf());

/** Hold a direction (keyboard on desktop, the joystick on touch). */
async function move(page: Page, dir: "right" | "down" | "left" | "up", ms: number, touch: boolean) {
  if (!touch) {
    const key = { right: "KeyD", down: "KeyS", left: "KeyA", up: "KeyW" }[dir];
    await page.keyboard.down(key); await page.waitForTimeout(ms); await page.keyboard.up(key);
    return;
  }
  const vp = page.viewportSize()!;
  const ox = vp.width * 0.22, oy = vp.height * 0.7;
  const [dx, dy] = { right: [60, 0], down: [0, 60], left: [-60, 0], up: [0, -60] }[dir];
  await page.mouse.move(ox, oy); await page.mouse.down();
  await page.mouse.move(ox + dx * 0.5, oy + dy * 0.5, { steps: 3 });
  await page.mouse.move(ox + dx, oy + dy, { steps: 3 });
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

for (const mode of MODES) {
  test(`${mode}: start from the menu, play, measure fps, reach results, restart`, async ({ page }, info) => {
    const touch = info.project.name.startsWith("mobile");
    const errors = watchConsole(page);
    await boot(page);
    if (mode === "classic") await page.screenshot({ path: `${SHOTS}/menu-${info.project.name}.png` });

    await page.locator(`.mode-card[data-mode="${mode}"]`).click();
    await expect(page.locator(".hud")).toBeVisible();
    if (touch) await expect(page.locator(".tbtn-a")).toBeVisible();
    const s0 = await state(page);
    expect(s0.mode).toBe(mode);
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__CR.perfReset());

    // play for real: move around and swing / use
    await move(page, "right", 700, touch);
    await move(page, "down", 700, touch);
    if (touch) await page.locator(".tbtn-a").click(); else await page.keyboard.press("Space");
    await move(page, "left", 600, touch);
    await page.waitForTimeout(1200);
    const s1 = await state(page);
    expect(s1.tick).toBeGreaterThan(120);
    expect(Math.abs(s1.x - s0.x) + Math.abs(s1.y - s0.y)).toBeGreaterThan(0.3); // the player actually moved

    // fps over the last ~300 frames
    const p = await perf(page);
    info.annotations.push({ type: "perf", description: `${mode} ${info.project.name}: ${JSON.stringify(p)}` });
    console.log(`PERF ${mode} ${info.project.name} ${JSON.stringify(p)}`);
    expect(p.fps).toBeGreaterThan(24);
    await page.screenshot({ path: `${SHOTS}/${mode}-${info.project.name}.png` });

    // pause / resume
    await page.locator('[data-act="pause"]').click();
    await expect(page.locator(".overlay .panel h2", { hasText: "Paused" })).toBeVisible();
    const tPaused = (await state(page)).tick;
    await page.waitForTimeout(400);
    expect((await state(page)).tick).toBe(tPaused);
    await page.locator('.overlay [data-act="resume"]').click();

    // fast-forward to the end of the run → results
    if (mode === "royale") {
      await page.evaluate(() => window.__CR.fastForward(60 * 60 * 4));
      const led = (await state(page)).ledger;
      expect(led.accounted).toBe(led.spawned); // copper conserved in the real client run
    } else {
      await page.evaluate(() => window.__CR.fastForward(60 * 60 * 20));
    }
    await expect(page.locator(".results")).toBeVisible({ timeout: 10_000 });
    await page.screenshot({ path: `${SHOTS}/${mode}-results-${info.project.name}.png` });

    // instant restart
    await page.locator('.results [data-act="restart"]').click();
    await expect(page.locator(".results")).toBeHidden();
    await page.waitForTimeout(500);
    const s2 = await state(page);
    expect(s2.mode).toBe(mode);
    expect(s2.over).toBe(false);
    expect(s2.tick).toBeLessThan(120);

    expect(errors, errors.join("\n")).toEqual([]);
  });
}

test("mode switching: classic → menu → deep → menu → royale without reload", async ({ page }) => {
  const errors = watchConsole(page);
  await boot(page);
  for (const mode of MODES) {
    await page.locator(`.mode-card[data-mode="${mode}"]`).click();
    await page.waitForTimeout(900);
    expect((await state(page)).mode).toBe(mode);
    await page.locator('[data-act="pause"]').click();
    await page.locator('.overlay [data-act="menu"]').click();
    await expect(page.locator(".menu")).toBeVisible();
    expect((await state(page)).screen).toBe("menu");
  }
  const p = await perf(page);
  expect(p.fps).toBeGreaterThan(24);
  expect(errors, errors.join("\n")).toEqual([]);
});

test("deep dive: clear a floor, pick an upgrade on the card screen", async ({ page }, info) => {
  const errors = watchConsole(page);
  await boot(page, 31);
  await page.locator('.mode-card[data-mode="deep"]').click();
  await page.evaluate(() => { window.__CR.autopilot(true); window.__CR.speed(8); });
  await expect(page.locator(".cards .card").first()).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => window.__CR.speed(null));
  await page.screenshot({ path: `${SHOTS}/deep-upgrade-${info.project.name}.png` });
  await expect(page.locator(".cards .card")).toHaveCount(3);
  await page.locator(".cards .card").first().click();
  await page.waitForTimeout(300);
  const s = await state(page);
  expect(s.floor).toBe(2);
  expect(s.screen).toBe("play");
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${SHOTS}/deep-floor2-${info.project.name}.png` });
  expect(errors, errors.join("\n")).toEqual([]);
});

test("royale mid-match screenshot (bots fighting, zone closing)", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop" && info.project.name !== "mobile-portrait");
  const errors = watchConsole(page);
  await boot(page, 777);
  await page.locator('.mode-card[data-mode="royale"]').click();
  await page.evaluate(() => window.__CR.fastForward(60 * 105));
  await page.waitForTimeout(1500);
  const s = await state(page);
  expect(s.ledger.accounted).toBe(s.ledger.spawned);
  await page.screenshot({ path: `${SHOTS}/royale-midmatch-${info.project.name}.png` });
  expect(errors, errors.join("\n")).toEqual([]);
});

test("mine wars: menu → profession → play → shop → full match → results → play again", async ({ page }, info) => {
  test.setTimeout(180_000);
  const touch = info.project.name.startsWith("mobile");
  const errors = watchConsole(page);
  await boot(page, 4242);
  await page.locator('.mode-card[data-mode="minewars"]').click();
  await expect(page.locator(".prof-card")).toHaveCount(4);
  await page.locator('.prof-card[data-prof="guard"]').click();
  await expect(page.locator(".hud")).toBeVisible();
  let s = await state(page);
  expect(s.mode).toBe("minewars");
  expect(s.prof).toBe("guard");
  expect(s.inBase).toBe(true);
  await page.evaluate(() => window.__CR.perfReset());
  await move(page, "right", 700, touch);
  if (touch) await page.locator(".tbtn-a").click(); else await page.keyboard.press("Space");
  await move(page, "left", 500, touch);
  await page.waitForTimeout(1200);
  const p = await perf(page);
  expect(p.fps).toBeGreaterThan(24);
  // shop: opened from the base, paid from deposited copper, the price goes to the war chest
  await page.evaluate(() => { window.__CR.grantDeposit(100); window.__CR.teleport(5.5, 17.5); });
  await page.waitForTimeout(200);
  if (touch) await page.locator(".tbtn-c").click(); else await page.keyboard.press("KeyE");
  await expect(page.locator(".mw-shop")).toBeVisible();
  await page.locator('[data-buy="pick"]').click();
  s = await state(page);
  expect(s.pickLvl).toBe(2);
  expect(s.chest).toBeGreaterThanOrEqual(60);
  if (touch) await page.locator(".mw-shop .close").click(); else await page.keyboard.press("KeyE");
  await expect(page.locator(".mw-shop")).toBeHidden();
  // the rest of the match, fast
  await page.evaluate(() => window.__CR.fastForward(60 * 720));
  await expect(page.locator(".results")).toBeVisible({ timeout: 15_000 });
  s = await state(page);
  expect(s.over).toBe(true);
  expect(s.ledgerOk).toBe(true);
  expect(s.chest).toBe(0);
  await page.locator('.results [data-act="restart"]').click();
  await page.waitForTimeout(500);
  s = await state(page);
  expect(s.screen).toBe("play");
  expect(s.mode).toBe("minewars");
  expect(s.tick).toBeLessThan(120);
  expect(errors, errors.join("\n")).toEqual([]);
});
