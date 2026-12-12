// Game controller: owns the current sim, the fixed-timestep loop, the replay
// log, input → sim, sim events → renderer/audio, and the DOM screens.

import { createSim, type AnySim, type ModeConfig, type ReplayLog, type ModeId } from "../sim";
import { quantizeInput, TICK_RATE, type SimEvent, type PlayerInput } from "../sim/core/types";
import { utcDateKey, type ClassicSim } from "../sim/modes/classic";
import type { DeepDiveSim } from "../sim/modes/deepdive";
import { RoyaleSim } from "../sim/modes/royale";
import { DeepAutopilot } from "../sim/bots/deepAutopilot";
import { UPGRADES, SYNERGIES, DEEP, type UpgradeId } from "../sim/tuning";
import { Renderer } from "./render/renderer";
import { Input } from "./input";
import { audio } from "./audio";
import { iconURL } from "./art/sprites";
import { hex } from "./art/pixel";

type Screen = "menu" | "play" | "choose" | "paused" | "results";
const STEP_MS = 1000 / TICK_RATE;
const $ = <E extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as E;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function randomSeed() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] >>> 1;
}

const MODE_INFO: Record<ModeId, { title: string; tag: string; desc: string; how: string; color: string }> = {
  classic: {
    title: "Classic Rush", tag: "30 SECONDS", color: "#ffb547",
    desc: "The original. Grab copper, chain combos, snatch diamonds and outrun the gas.",
    how: "Move: WASD / arrows / stick · Magnet: J or Space (from 5 s) · Speed: K or Shift (from 10 s)",
  },
  deep: {
    title: "Deep Dive", tag: "ROGUELITE", color: "#7dff9a",
    desc: "Dig through rock, fill the copper quota, ride the lift. 5 floors, upgrades, and the Gas Heart below.",
    how: "Move into rock to dig · Swing: J / Space · Ability: K / Shift",
  },
  royale: {
    title: "Copper Royale", tag: "6 PLAYERS", color: "#4fc3ff",
    desc: "Three minutes, six miners. Mine, bump rivals to steal copper, bank it before the gas closes in.",
    how: "Swing: J / Space (hits rivals) · Power-up: K / Shift · Stand on a cart to bank",
  },
};

export class Game {
  readonly renderer = new Renderer();
  input!: Input;
  sim: AnySim | null = null;
  private attract: RoyaleSim | null = null;
  screen: Screen = "menu";
  mode: ModeId | null = null;
  private acc = 0;
  private log: ReplayLog | null = null;
  private seed = 0;
  private endTimer = -1;
  private lastFrame = performance.now();
  private frameTimes: number[] = [];
  private hudCache = new Map<string, string>();
  private ui!: HTMLElement;
  private speedOverride: number | null = null;
  autopilot: DeepAutopilot | null = null;

  async boot(root: HTMLElement) {
    await this.renderer.init(root);
    this.ui = document.createElement("div");
    this.ui.id = "ui";
    root.appendChild(this.ui);
    this.input = new Input(root);
    this.input.onPause = () => this.togglePause();
    this.input.onRestart = () => { if (this.screen === "results" || this.screen === "paused") this.restart(); };
    this.input.onKey = (code) => this.onKey(code);
    this.buildUI();
    this.showMenu();
    this.renderer.app.ticker.add(() => this.frame());
    document.addEventListener("visibilitychange", () => { if (document.hidden && this.screen === "play") this.togglePause(); });
    window.addEventListener("pointerdown", () => audio.unlock(), { capture: true });
    window.addEventListener("keydown", () => audio.unlock(), { capture: true });
  }

  // =========================================================================
  // Loop
  // =========================================================================
  private frame() {
    const now = performance.now();
    const dtMs = Math.min(250, now - this.lastFrame);
    this.lastFrame = now;
    this.frameTimes.push(dtMs);
    if (this.frameTimes.length > 600) this.frameTimes.shift();

    if (this.screen === "menu" && this.attract) {
      this.acc += dtMs;
      while (this.acc >= STEP_MS) {
        this.renderer.snapshot();
        this.attract.step([]);
        this.renderer.onEvents(this.attract.events, -99);
        this.acc -= STEP_MS;
        if (this.attract.over) this.startAttract();
      }
      this.renderer.alpha = this.acc / STEP_MS;
    } else if (this.sim && (this.screen === "play" || this.screen === "results")) {
      const scale = this.speedOverride ?? 1;
      this.acc += dtMs * scale;
      let guard = 0;
      while (this.acc >= STEP_MS && guard++ < 8) {
        this.tick();
        this.acc -= STEP_MS;
        if (this.screen !== "play" && this.screen !== "results") { this.acc = 0; break; }
      }
      if (guard >= 8) this.acc = 0;
      this.renderer.alpha = Math.min(1, this.acc / STEP_MS);
    }
    this.renderer.render(dtMs / 1000);
    if (this.sim && this.screen !== "menu") this.updateHUD();
  }

  private tick() {
    const sim = this.sim!;
    if (sim.over) {
      if (this.endTimer > 0 && --this.endTimer === 0) this.showResults();
      return;
    }
    if (sim.mode === "deep" && sim.phase === "choose") { this.showChoose(); return; }
    this.renderer.snapshot();
    let inp: PlayerInput = this.autopilot && sim.mode === "deep" ? this.autopilot.think() : this.input.sample();
    inp = quantizeInput(inp);
    this.log!.inputs.push(inp);
    sim.step([inp]);
    this.renderer.onEvents(sim.events, 0);
    this.playEvents(sim.events, sim);
    if (sim.over && this.endTimer < 0) {
      this.endTimer = 75;
      const won = sim.mode === "deep" ? sim.phase === "victory" : sim.mode === "royale" ? sim.results()[0].id === 0 : !sim.died;
      audio.play(won ? "win" : "lose");
    }
  }

  private playEvents(events: SimEvent[], sim: AnySim) {
    let me = { x: 0, y: 0 };
    if (sim.mode === "classic") me = sim.player; else if (sim.mode === "deep") me = sim.player; else me = sim.miners[0];
    const near = (x: number, y: number, r = 7) => (x - me.x) ** 2 + (y - me.y) ** 2 < r * r;
    const combo = sim.mode === "classic" ? sim.comboCount : sim.mode === "deep" ? sim.combo : 0;
    for (const e of events) {
      switch (e.k) {
        case "copper": if (e.by === 0) audio.play("copper", { combo }); break;
        case "diamond": audio.play("diamond"); break;
        case "combo": audio.play("combo"); break;
        case "dig": if (e.by === 0) audio.play("dig"); break;
        case "break": if (e.by === 0 || near(e.x, e.y, 5)) audio.play("break", { tile: e.tile }); break;
        case "swing": if (e.by === 0) audio.play("swing"); break;
        case "hit": if (e.by === 0 || e.target === 0 || near(e.x, e.y)) audio.play("hit"); break;
        case "ko": if (e.by === 0 || e.target === 0 || near(e.x, e.y)) audio.play("ko"); break;
        case "bank": if (e.by === 0) audio.play("bank"); break;
        case "ability": if (e.by === 0 || near(e.x, e.y)) audio.play("ability"); break;
        case "pickupAbility": if (e.by === 0) audio.play("pickup"); break;
        case "explode": if (near(e.x, e.y, 10)) audio.play("explode"); break;
        case "freeze": if (near(e.x, e.y, 9)) audio.play("freeze"); break;
        case "shieldBlock": if (near(e.x, e.y)) audio.play("shield"); break;
        case "hurt": if (e.id === 0) audio.play("hurt"); break;
        case "frenzy": audio.play("frenzy"); audio.intensity = 1; break;
        case "warn": audio.play("warn"); break;
        case "caveWarn": if (near(e.x, e.y, 9)) audio.play("caveWarn"); break;
        case "caveIn": if (near(e.x, e.y, 9)) audio.play("caveIn"); break;
        case "gasWake": audio.play("gasWake"); break;
        case "elevatorOpen": audio.play("elevator"); break;
        case "zone": audio.play("zone"); audio.intensity = Math.min(1, e.phase * 0.33); break;
        case "toast": this.toast(e.text, e.sub, e.color); break;
      }
    }
  }

  // =========================================================================
  // Flow
  // =========================================================================
  start(mode: ModeId, opts: { seed?: number } = {}) {
    audio.unlock();
    this.seed = opts.seed ?? (Number(new URLSearchParams(location.search).get("seed")) || randomSeed());
    let cfg: ModeConfig;
    if (mode === "classic") {
      const runIndex = Number(localStorage.getItem("cr2.classic.run") || "0");
      localStorage.setItem("cr2.classic.run", String(runIndex + 1));
      cfg = { mode, seed: this.seed, runIndex, dateKey: utcDateKey(new Date()), touch: this.input.touchMode };
    } else if (mode === "deep") cfg = { mode, seed: this.seed };
    else cfg = { mode, seed: this.seed, humans: 1 };
    this.sim = createSim(cfg);
    this.mode = mode;
    this.log = { config: cfg, inputs: [], commands: [] };
    this.attract = null;
    this.endTimer = -1;
    this.acc = 0;
    this.autopilot = null;
    this.renderer.attach(this.sim);
    audio.setTheme(mode);
    audio.play("start");
    this.setScreen("play");
    this.buildHUD();
    // first-frame toasts (constructed sims queue a toast before step 1)
    this.playEvents(this.sim.events, this.sim);
  }

  restart() { if (this.mode) this.start(this.mode); }

  showMenu() {
    this.sim = null;
    this.mode = null;
    this.autopilot = null;
    this.startAttract();
    audio.setTheme("menu");
    this.setScreen("menu");
    this.renderMenuBest();
  }

  private startAttract() {
    this.attract = new RoyaleSim({ seed: randomSeed(), humans: 0 });
    this.renderer.attach(this.attract);
  }

  togglePause() {
    if (this.screen === "play") { this.setScreen("paused"); audio.play("click"); }
    else if (this.screen === "paused") { this.setScreen("play"); this.lastFrame = performance.now(); }
  }

  private onKey(code: string) {
    if (this.screen === "menu") {
      if (code === "Digit1") this.start("classic");
      if (code === "Digit2") this.start("deep");
      if (code === "Digit3") this.start("royale");
    } else if (this.screen === "choose") {
      const i = { Digit1: 0, Digit2: 1, Digit3: 2, KeyJ: -1 }[code];
      if (i !== undefined && i >= 0) this.choose(i);
    } else if (this.screen === "results") {
      if (code === "Enter" || code === "Space") this.restart();
      if (code === "KeyM" || code === "Escape") this.showMenu();
    } else if (this.screen === "paused" && code === "KeyM") this.showMenu();
  }

  choose(i: number) {
    const sim = this.sim as DeepDiveSim;
    if (!sim || sim.mode !== "deep" || sim.phase !== "choose" || i >= sim.offer.length) return;
    this.log!.commands.push({ tick: this.log!.inputs.length, cmd: "upgrade", arg: i });
    sim.chooseUpgrade(i);
    audio.play("levelup");
    this.setScreen("play");
    this.playEvents(sim.events, sim);
    this.buildHUD();
  }

  private setScreen(s: Screen) {
    this.screen = s;
    document.body.dataset.screen = s;
    this.input.enabled = s === "play";
    this.input.setVisible(s === "play");
    for (const el of this.ui.querySelectorAll<HTMLElement>("[data-screen]")) el.hidden = !el.dataset.screen!.split(" ").includes(s);
  }

  // =========================================================================
  // DOM UI
  // =========================================================================
  private buildUI() {
    const card = (m: ModeId, n: number) => {
      const i = MODE_INFO[m];
      return `<button class="mode-card" data-mode="${m}" style="--accent:${i.color}">
        <canvas class="mode-art" data-art="${m}" width="96" height="64"></canvas>
        <span class="mode-tag">${i.tag}</span>
        <span class="mode-title">${i.title}</span>
        <span class="mode-desc">${i.desc}</span>
        <span class="mode-best" data-best="${m}"></span>
        <span class="mode-play">PLAY <kbd>${n}</kbd></span>
      </button>`;
    };
    this.ui.innerHTML = `
      <section class="menu" data-screen="menu">
        <div class="logo"><span class="logo-copper">COPPER</span><span class="logo-rush">RUSH</span><span class="logo-v">2.0</span></div>
        <p class="tagline">Dig fast. Grab copper. Don't get gassed.</p>
        <div class="modes">${card("classic", 1)}${card("deep", 2)}${card("royale", 3)}</div>
        <div class="menu-foot">
          <button class="chip" data-act="music"></button>
          <button class="chip" data-act="sfx"></button>
          <span class="muted">Local prototype · bots are labelled BOT · no account, no wallet</span>
        </div>
      </section>

      <section class="hud" data-screen="play paused choose results">
        <div class="hud-top">
          <div class="hud-left" id="hud-left"></div>
          <div class="hud-center" id="hud-center"></div>
          <div class="hud-right"><button class="icon-btn" data-act="pause" aria-label="Pause"><span class="pause-ico"></span></button></div>
        </div>
        <div class="hud-side" id="hud-side"></div>
        <div class="hud-bottom" id="hud-bottom"></div>
        <div class="toasts" id="toasts"></div>
      </section>

      <section class="overlay" data-screen="paused">
        <div class="panel">
          <h2>Paused</h2>
          <button class="btn primary" data-act="resume">Resume</button>
          <button class="btn" data-act="restart">Restart <kbd>R</kbd></button>
          <button class="btn" data-act="menu">Main menu <kbd>M</kbd></button>
          <div class="row"><button class="chip" data-act="music"></button><button class="chip" data-act="sfx"></button></div>
        </div>
      </section>

      <section class="overlay" data-screen="choose">
        <div class="choose">
          <h2 id="choose-title">Floor cleared</h2>
          <p class="muted">Pick one upgrade <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd></p>
          <div class="cards" id="cards"></div>
        </div>
      </section>

      <section class="overlay" data-screen="results">
        <div class="panel results" id="results"></div>
      </section>`;

    this.ui.addEventListener("click", (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>("[data-act],[data-mode],[data-card]");
      if (!t) return;
      audio.unlock();
      if (t.dataset.mode) return this.start(t.dataset.mode as ModeId);
      if (t.dataset.card) return this.choose(Number(t.dataset.card));
      switch (t.dataset.act) {
        case "pause": this.togglePause(); break;
        case "resume": this.togglePause(); break;
        case "restart": this.restart(); break;
        case "menu": this.showMenu(); break;
        case "music": audio.setMusic(!audio.musicOn); this.syncToggles(); break;
        case "sfx": audio.setSfx(!audio.sfxOn); this.syncToggles(); break;
      }
      audio.play("click");
    });
    this.syncToggles();
    this.drawModeArt();
  }

  private syncToggles() {
    for (const b of this.ui.querySelectorAll<HTMLElement>('[data-act="music"]')) { b.textContent = "Music: " + (audio.musicOn ? "ON" : "OFF"); b.classList.toggle("off", !audio.musicOn); }
    for (const b of this.ui.querySelectorAll<HTMLElement>('[data-act="sfx"]')) { b.textContent = "Sound: " + (audio.sfxOn ? "ON" : "OFF"); b.classList.toggle("off", !audio.sfxOn); }
  }

  /** Small pixel scenes on the mode cards, drawn with the game's own sprites. */
  private drawModeArt() {
    import("./art/sprites").then((S) => {
      for (const c of this.ui.querySelectorAll<HTMLCanvasElement>(".mode-art")) {
        const ctx = c.getContext("2d")!;
        ctx.imageSmoothingEnabled = false;
        const m = c.dataset.art as ModeId;
        const bg = ctx.createLinearGradient(0, 0, 0, 64);
        bg.addColorStop(0, m === "deep" ? "#0d1a12" : m === "royale" ? "#0f1622" : "#1d140e");
        bg.addColorStop(1, "#07060a");
        ctx.fillStyle = bg; ctx.fillRect(0, 0, 96, 64);
        // floor strip
        ctx.fillStyle = "#3a2f27"; ctx.fillRect(0, 46, 96, 18);
        ctx.fillStyle = "#2c241e"; for (let x = 0; x < 96; x += 8) ctx.fillRect(x, 46, 4, 18);
        ctx.fillStyle = "#6b4a2f"; ctx.fillRect(0, 34, 18, 12); ctx.fillRect(78, 30, 18, 16);
        ctx.fillStyle = "#3e2a1a"; ctx.fillRect(0, 42, 18, 4); ctx.fillRect(78, 42, 18, 4);
        if (m === "classic") {
          ctx.drawImage(S.minerFrame(0xffb547, "walk1"), 26, 30);
          ctx.drawImage(S.gasCanvas(1, true), 62, 26);
          for (const x of [8, 14, 46, 52]) ctx.drawImage(S.nuggetCanvas(), x, 50);
          ctx.drawImage(S.gemCanvas("blue"), 44, 30);
        } else if (m === "deep") {
          ctx.drawImage(S.minerFrame(0xffb547, "stand"), 20, 30);
          ctx.drawImage(S.batCanvas(0), 52, 10);
          ctx.drawImage(S.elevatorCanvas(true), 70, 30);
          ctx.drawImage(S.gasCanvas(2), 40, 28);
          ctx.fillStyle = "#e0823a"; ctx.fillRect(4, 37, 3, 3); ctx.fillRect(10, 40, 3, 3);
        } else {
          ctx.drawImage(S.bankCanvas(), 34, 22);
          ctx.drawImage(S.minerFrame(0x4fc3ff, "walk1"), 8, 30);
          ctx.drawImage(S.minerFrame(0xff5d73, "walk2"), 66, 30);
          ctx.drawImage(S.crateCanvas(), 82, 32);
          for (const x of [24, 30]) ctx.drawImage(S.nuggetCanvas(), x, 52);
        }
        // lamp glow
        const lg = ctx.createRadialGradient(48, 38, 2, 48, 38, 46);
        lg.addColorStop(0, "rgba(255,210,140,0.18)"); lg.addColorStop(1, "rgba(0,0,0,0.35)");
        ctx.fillStyle = lg; ctx.fillRect(0, 0, 96, 64);
      }
    });
  }

  private renderMenuBest() {
    for (const m of ["classic", "deep", "royale"] as ModeId[]) {
      const el = $(`[data-best="${m}"]`, this.ui);
      const b = JSON.parse(localStorage.getItem("cr2.best." + m) || "null");
      el.textContent = !b ? "No runs yet" : m === "classic" ? `Best ${b.score}` : m === "deep" ? `Best ${b.score} · floor ${b.floor}` : `Best #${b.rank} · ${b.banked} banked`;
    }
  }

  private toast(text: string, sub?: string, color = "#ffcf7a") {
    const box = $("#toasts", this.ui);
    const el = document.createElement("div");
    el.className = "toast";
    el.style.setProperty("--c", color);
    el.innerHTML = `<b>${esc(text)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}`;
    box.appendChild(el);
    while (box.children.length > 2) box.firstElementChild!.remove();
    setTimeout(() => el.classList.add("out"), 1900);
    setTimeout(() => el.remove(), 2400);
  }

  // ---- HUD -----------------------------------------------------------------
  private set(id: string, html: string) {
    if (this.hudCache.get(id) === html) return;
    this.hudCache.set(id, html);
    const el = document.getElementById(id);
    if (el) el.innerHTML = html;
  }

  private buildHUD() {
    this.hudCache.clear();
    document.body.dataset.mode = this.mode || "";
  }

  private hearts(hp: number, max: number) {
    let s = "";
    for (let i = 0; i < max; i++) s += `<i class="heart ${i < hp ? "" : "empty"}"></i>`;
    return `<span class="hearts">${s}</span>`;
  }

  private ability(ab: { id: string; charges: number } | null, label = "") {
    if (!ab) return `<span class="abil empty">${label || "no power-up"}</span>`;
    return `<span class="abil"><img src="${iconURL(ab.id)}" alt=""><b>${ab.id.toUpperCase()}</b>${ab.charges > 1 ? `<em>x${ab.charges}</em>` : ""}</span>`;
  }

  private updateHUD() {
    const sim = this.sim!;
    if (sim.mode === "classic") this.hudClassic(sim);
    else if (sim.mode === "deep") this.hudDeep(sim);
    else this.hudRoyale(sim);
  }

  private hudClassic(s: ClassicSim) {
    const left = Math.ceil(s.leftMs / 1000);
    this.set("hud-left", `<div class="stat big"><small>SCORE</small><b>${s.score()}</b></div>
      <div class="stat"><small>COPPER</small><b>${s.copperCollected}</b></div>
      <div class="stat ${s.comboMult > 1 ? "hot" : ""}"><small>COMBO</small><b>${s.comboCount} <em>x${s.comboMult.toFixed(1)}</em></b></div>`);
    this.set("hud-center", `<div class="timer ${left <= 5 ? "danger" : ""}">${left}</div><div class="sub" style="color:${s.mutator.color}">${esc(s.mutator.name)}${s.frenzy ? " · FRENZY" : ""}</div>`);
    const mag = s.puUsed.mag ? "used" : s.magActive ? "active" : s.puAvail.mag ? "ready" : "locked";
    const spd = s.puUsed.spd ? "used" : s.spdActive ? "active" : s.puAvail.spd ? "ready" : "locked";
    this.set("hud-bottom", `<div class="pu ${mag}"><img src="${iconURL("magnet")}" alt=""><span>MAGNET</span><kbd>J</kbd></div>
      <div class="pu ${spd}"><img src="${iconURL("dash")}" alt=""><span>SPEED</span><kbd>K</kbd></div>`);
    this.set("hud-side", "");
    this.input.setLabels("MAGNET", "SPEED", spd === "ready", mag === "ready");
  }

  private hudDeep(s: DeepDiveSim) {
    const p = s.player;
    const q = s.isBossFloor ? `<div class="quota boss"><small>THE GAS HEART</small><b>Valves ${s.valves.filter((v) => v.broken).length}/${s.valves.length}</b></div>`
      : `<div class="quota ${s.elevatorOpen ? "done" : ""}"><small>${s.elevatorOpen ? "LIFT OPEN — GO!" : "COPPER QUOTA"}</small>
         <div class="bar"><i style="width:${Math.min(100, (s.floorCopper / s.quota) * 100)}%"></i></div><b>${Math.min(s.floorCopper, s.quota)}/${s.quota}</b></div>`;
    this.set("hud-left", `${this.hearts(p.hp, p.maxHp)}<div class="stat big"><small>SCORE</small><b>${s.score}</b></div>
      <div class="stat ${s.combo >= 5 ? "hot" : ""}"><small>COMBO</small><b>${s.combo} <em>x${s.comboMult.toFixed(1)}</em></b></div>`);
    this.set("hud-center", `<div class="floor">FLOOR ${s.floor + 1}<small>/${DEEP.floors}</small></div>${q}`);
    const ups = Object.entries(s.upgrades).map(([id, n]) => `<span class="up" title="${esc(UPGRADES[id as UpgradeId].name)}"><img src="${iconURL(UPGRADES[id as UpgradeId].icon)}" alt="">${n! > 1 ? `<em>${n}</em>` : ""}</span>`).join("");
    this.set("hud-side", ups ? `<div class="ups">${ups}</div>` : "");
    this.set("hud-bottom", this.ability(p.ability, "find crates for power-ups"));
    this.input.setLabels("DIG", p.ability ? p.ability.id.toUpperCase() : "—", !!p.ability);
  }

  private hudRoyale(s: RoyaleSim) {
    const me = s.miners[0];
    const sec = Math.ceil(s.secondsLeft);
    const mm = Math.floor(sec / 60), ss = String(sec % 60).padStart(2, "0");
    this.set("hud-left", `${this.hearts(me.alive ? me.hp : 0, me.maxHp)}
      <div class="stat"><small>CARRIED</small><b class="carry">${me.carried}</b></div>
      <div class="stat big"><small>BANKED</small><b class="banked">${me.banked}</b></div>`);
    this.set("hud-center", `<div class="timer ${sec <= 30 ? "danger" : ""}">${mm}:${ss}</div><div class="sub">${s.surge ? "COPPER SURGE x2" : s.zone.phase ? "GAS CLOSING" : "Bank the most copper"}</div>`);
    const rows = s.standings().map((m, i) => `<li class="${m.id === 0 ? "me" : ""} ${m.alive ? "" : "dead"}"><span class="rk">${i + 1}</span><i style="background:${hex(m.color)}"></i><span class="nm">${esc(m.name)}${m.isBot ? '<em class="bot">BOT</em>' : ""}</span><b>${m.banked}</b></li>`).join("");
    this.set("hud-side", `<ol class="board">${rows}</ol>`);
    const resp = !me.alive ? `<span class="abil empty">Respawning in ${Math.max(0, Math.ceil((me.respawnTick - s.tick) / 60))}…</span>` : this.ability(me.ability, "grab a crate");
    this.set("hud-bottom", resp);
    this.input.setLabels("SWING", me.ability ? me.ability.id.toUpperCase() : "—", !!me.ability);
  }

  // ---- Deep: upgrade choice ------------------------------------------------
  private showChoose() {
    if (this.screen === "choose") return;
    const s = this.sim as DeepDiveSim;
    this.setScreen("choose");
    audio.play("elevator");
    $("#choose-title", this.ui).textContent = `Floor ${s.floor + 1} cleared`;
    $("#cards", this.ui).innerHTML = s.offer.map((id, i) => {
      const u = UPGRADES[id];
      const lvl = s.upgrades[id] || 0;
      const syn = SYNERGIES.find((x) => x.needs.includes(id) && !s.synergies.includes(x.id) && x.needs.every((n) => n === id || s.upgrades[n]));
      return `<button class="card" data-card="${i}">
        <img src="${iconURL(u.icon)}" alt="">
        <b>${esc(u.name)}${u.max > 1 ? ` <em>${lvl + 1}/${u.max}</em>` : ""}</b>
        <span>${esc(u.desc)}</span>
        ${syn ? `<span class="syn">Unlocks synergy: ${esc(syn.name)}</span>` : ""}
        <kbd>${i + 1}</kbd>
      </button>`;
    }).join("");
  }

  // ---- results -----------------------------------------------------------------
  private showResults() {
    const sim = this.sim!;
    this.setScreen("results");
    const key = "cr2.best." + sim.mode;
    const prev = JSON.parse(localStorage.getItem(key) || "null");
    let html = "";
    let isBest = false;
    if (sim.mode === "classic") {
      const r = sim.results();
      isBest = !prev || r.score > prev.score;
      if (isBest) localStorage.setItem(key, JSON.stringify({ score: r.score }));
      html = `<h2 class="${r.died ? "lose" : "win"}">${r.died ? "Caught by the gas" : "Time!"}</h2>
        <div class="score">${r.score}</div>${isBest ? '<div class="best">NEW BEST</div>' : `<div class="muted">Best ${prev.score}</div>`}
        <div class="grid">
          <div><small>Copper</small><b>${r.copper}</b></div><div><small>Risk copper</small><b>${r.riskCopper}</b></div>
          <div><small>Max combo</small><b>${r.maxCombo}</b></div><div><small>Diamonds</small><b>${r.diamonds}</b></div>
          <div><small>Survived</small><b>${(r.survivedMs / 1000).toFixed(1)}s</b></div><div><small>Map</small><b>${esc(r.map)}</b></div>
        </div>
        <p class="muted small">Score = (copper ${r.copperScore} × combo ${r.comboMult.toFixed(1)} + diamonds ${r.diamondAdd}) × ${r.diamondMult.toFixed(2)}</p>`;
    } else if (sim.mode === "deep") {
      const r = sim.results();
      isBest = !prev || r.score > prev.score;
      if (isBest) localStorage.setItem(key, JSON.stringify({ score: r.score, floor: r.floor }));
      const ups = Object.keys(r.upgrades).map((id) => `<img title="${esc(UPGRADES[id as UpgradeId].name)}" src="${iconURL(UPGRADES[id as UpgradeId].icon)}" alt="">`).join("");
      html = `<h2 class="${r.victory ? "win" : "lose"}">${r.victory ? "The Gas Heart is destroyed!" : `Lost on floor ${r.floor}`}</h2>
        ${r.victory ? "" : `<div class="muted">${esc(causeText(r.cause))}</div>`}
        <div class="score">${r.score}</div>${isBest ? '<div class="best">NEW BEST</div>' : `<div class="muted">Best ${prev.score}</div>`}
        <div class="grid">
          <div><small>Floor</small><b>${r.floor}/${DEEP.floors}</b></div><div><small>Copper</small><b>${r.copper}</b></div>
          <div><small>Max combo</small><b>${r.maxCombo}</b></div><div><small>Enemies</small><b>${r.kills}</b></div>
          <div><small>Diamonds</small><b>${r.diamonds}</b></div><div><small>Time</small><b>${fmtTime(r.seconds)}</b></div>
        </div>
        ${ups ? `<div class="ups-row">${ups}</div>` : ""}
        ${r.synergies.length ? `<p class="syn">Synergies: ${r.synergies.map((id) => esc(SYNERGIES.find((x) => x.id === id)?.name || id)).join(", ")}</p>` : ""}`;
    } else {
      const res = sim.results();
      const me = res.find((r) => r.id === 0)!;
      isBest = me.banked > 0 && (!prev || me.rank < prev.rank || (me.rank === prev.rank && me.banked > prev.banked));
      if (isBest) localStorage.setItem(key, JSON.stringify({ rank: me.rank, banked: me.banked }));
      html = `<h2 class="${me.rank === 1 ? "win" : "lose"}">${me.rank === 1 ? "Victory!" : `You placed #${me.rank}`}</h2>
        <div class="score">${me.banked}<small> banked</small></div>${isBest ? '<div class="best">NEW BEST</div>' : ""}
        <ol class="board final">${res.map((r) => `<li class="${r.id === 0 ? "me" : ""}"><span class="rk">${r.rank}</span><i style="background:${hex(r.color)}"></i><span class="nm">${esc(r.name)}${r.isBot ? '<em class="bot">BOT</em>' : ""}</span><span class="kd">${r.kos} KO · ${r.deaths} down</span><b>${r.banked}</b></li>`).join("")}</ol>`;
    }
    $("#results", this.ui).innerHTML = `${html}
      <div class="row">
        <button class="btn primary" data-act="restart">Play again <kbd>Enter</kbd></button>
        <button class="btn" data-act="menu">Menu <kbd>M</kbd></button>
      </div>
      <p class="muted small">Seed ${this.seed} · replay ${this.log!.inputs.length} ticks</p>`;
  }

  // =========================================================================
  // Test / debug hooks (window.__CR)
  // =========================================================================
  debugAPI() {
    return {
      start: (m: ModeId, seed?: number) => this.start(m, { seed }),
      menu: () => this.showMenu(),
      choose: (i: number) => this.choose(i),
      pause: () => this.togglePause(),
      state: () => {
        const s = this.sim;
        const base: Record<string, unknown> = { screen: this.screen, mode: this.mode, tick: s?.tick ?? 0, over: s?.over ?? false, seed: this.seed };
        if (s?.mode === "classic") Object.assign(base, { score: s.score(), copper: s.copperCollected, died: s.died, x: s.player.x, y: s.player.y });
        if (s?.mode === "deep") Object.assign(base, { score: s.score, floor: s.floor + 1, phase: s.phase, hp: s.player.hp, copper: s.floorCopper, quota: s.quota, x: s.player.x, y: s.player.y });
        if (s?.mode === "royale") Object.assign(base, { banked: s.miners[0].banked, carried: s.miners[0].carried, secondsLeft: s.secondsLeft, x: s.miners[0].x, y: s.miners[0].y, ledger: s.ledgerCheck() });
        return base;
      },
      perfReset: () => { this.frameTimes = []; },
      perf: () => {
        const t = this.frameTimes.slice(-300);
        const sorted = [...t].sort((a, b) => a - b);
        const avg = t.reduce((a, b) => a + b, 0) / Math.max(1, t.length);
        return { frames: t.length, avgMs: +avg.toFixed(2), fps: +(1000 / avg).toFixed(1), p95Ms: +(sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(2), maxMs: +(sorted.at(-1) || 0).toFixed(2) };
      },
      /** run the sim N ticks as fast as possible (Deep uses the autopilot). */
      fastForward: (n: number) => {
        const s = this.sim;
        if (!s) return;
        const ap = s.mode === "deep" ? new DeepAutopilot(s) : null;
        for (let i = 0; i < n && !s.over; i++) {
          if (s.mode === "deep" && s.phase === "choose") { this.log!.commands.push({ tick: this.log!.inputs.length, cmd: "upgrade", arg: 0 }); s.chooseUpgrade(0); continue; }
          const inp = quantizeInput(ap ? ap.think() : { mx: 0, my: 0, a: false, b: false });
          this.log!.inputs.push(inp);
          this.renderer.snapshot();
          s.step([inp]);
        }
        if (s.over && this.endTimer < 0) this.endTimer = 2;
        this.screen === "choose" && s.mode === "deep" && s.phase === "play" && this.setScreen("play");
      },
      autopilot: (on: boolean) => { this.autopilot = on && this.sim?.mode === "deep" ? new DeepAutopilot(this.sim) : null; },
      speed: (x: number | null) => { this.speedOverride = x; },
      replayLog: () => this.log,
    };
  }
}

function fmtTime(s: number) { return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
function causeText(c: string) {
  if (c.includes("heart")) return "Overwhelmed at the Gas Heart";
  if (c.includes("gas")) return "Caught by the gas";
  if (c.includes("bat")) return "Swarmed by bats";
  if (c.includes("cave")) return "Crushed by a cave-in";
  return c || "Out of hearts";
}

