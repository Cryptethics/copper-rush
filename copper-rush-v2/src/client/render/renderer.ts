// Pixi renderer for all three modes. Reads sim state, never mutates it.
//
// Layers (back → front):
//   world      map + decals + y-sorted entities          (camera space)
//   light      lightmap RenderTexture, multiply blended  (screen space)
//   glow       additive bloom sprites above the dark     (camera space)
//   top        names, floating text, zone gas            (camera space)
//   screen     off-screen indicators                     (screen space)

import {
  Application, BitmapFont, BitmapText, Container, Graphics, RenderTexture, Sprite, Texture, TextureSource,
} from "pixi.js";
import type { AnySim } from "../../sim";
import { T, type SimEvent } from "../../sim/core/types";
import type { ClassicSim } from "../../sim/modes/classic";
import type { DeepDiveSim } from "../../sim/modes/deepdive";
import type { RoyaleSim } from "../../sim/modes/royale";
import type { MineWarsSim } from "../../sim/modes/minewars";
import { TEAM_COLORS } from "../../sim/modes/minewars";
import type { Miner } from "../../sim/world/arena";
import { ROYALE, MINE_WARS, type Profession } from "../../sim/tuning";
import { PixBuf, radialCanvas, makeCanvas, hex } from "../art/pixel";
import { paintGrid, repaintDirty, setTileExtra, THEMES, TS, type Theme } from "../art/tiles";
import * as MW from "../art/mineWarsArt";
import * as S from "../art/sprites";

TextureSource.defaultOptions.scaleMode = "nearest";

const FONT = "Pixelify Sans, monospace";

interface Particle {
  sp: Sprite; x: number; y: number; vx: number; vy: number; life: number; max: number;
  grav: number; size: number; fade: boolean; spin: number;
}
interface Floater { t: BitmapText; x: number; y: number; vy: number; life: number; max: number }

// Floating numbers and name tags use ONE pre-rendered bitmap font (white glyphs with a
// dark outline, tinted per use). Changing their text never re-rasterises a texture,
// which removed the 80-110 ms frame spikes the old per-number Text objects caused.
const BMFONT = "CRPixel";
let bmInstalled = false;
function installBitmapFont() {
  if (bmInstalled) return;
  bmInstalled = true;
  BitmapFont.install({
    name: BMFONT,
    style: { fontFamily: FONT, fontSize: 28, fill: "#ffffff", stroke: { color: "#140d0b", width: 6 }, fontWeight: "700" },
    chars: [["a", "z"], ["A", "Z"], ["0", "9"], " +-x!.,:/·%#?'()&"],
    resolution: 1,
    padding: 4,
  });
}
const tintOf = (c: string | number) => (typeof c === "number" ? c : parseInt(c.slice(1), 16));
function bmText(text: string, color: string | number, size = 28) {
  installBitmapFont();
  const t = new BitmapText({ text, style: { fontFamily: BMFONT, fontSize: size } });
  t.tint = tintOf(color);
  return t;
}

/** Simple sprite pool: request() hands out sprites in order each frame. */
class Pool {
  private items: Sprite[] = [];
  private n = 0;
  constructor(private parent: Container) {}
  begin() { this.n = 0; }
  get(tex: Texture): Sprite {
    let s = this.items[this.n];
    if (!s) { s = new Sprite(tex); s.anchor.set(0.5); this.parent.addChild(s); this.items.push(s); }
    else if (s.texture !== tex) s.texture = tex;
    s.visible = true; s.alpha = 1; s.tint = 0xffffff; s.rotation = 0; s.scale.set(1); s.blendMode = "normal";
    this.n++;
    return s;
  }
  end() { for (let i = this.n; i < this.items.length; i++) this.items[i].visible = false; }
}

export class Renderer {
  app!: Application;
  private world = new Container();
  private mapSprite = new Sprite();
  private fogSprite = new Sprite();
  private decal = new Container();
  private ents = new Container();
  private fx = new Container();
  private lightRoot = new Container();
  private lightRT!: RenderTexture;
  private lightSprite = new Sprite();
  private glow = new Container();
  private top = new Container();
  private screen = new Container();
  private zoneG = new Graphics();
  private bossBar = new Graphics();

  private entPool!: Pool; private decalPool!: Pool; private lightPool!: Pool; private glowPool!: Pool;
  private topPool!: Pool; private screenPool!: Pool;
  private tex: Record<string, Texture> = {};
  private minerTex = new Map<string, Texture>();
  private particles: Particle[] = [];
  private partFree: Sprite[] = [];
  private floaters: Floater[] = [];
  private floaterFree: BitmapText[] = [];
  private nameTags = new Map<number, BitmapText>();

  private sim: AnySim | null = null;
  private grid: AnySim["grid"] | null = null;
  private buf: PixBuf | null = null;
  private mapCtx: CanvasRenderingContext2D | null = null;
  private fogCanvas: HTMLCanvasElement | null = null;
  private fogCount = -1;
  private theme: Theme = THEMES.classic;
  private oreGlow = false;

  /** camera in tile units */
  cam = { x: 10, y: 10, zoom: 3 };
  private shake = 0;
  private shakeX = 0; private shakeY = 0;
  private time = 0;
  private prev = new WeakMap<object, { x: number; y: number }>();
  alpha = 1; // interpolation factor set by the loop
  private hitFlash = new Map<number, number>(); // miner id → time
  private flash = 0;

  async init(parent: HTMLElement) {
    this.app = new Application();
    await this.app.init({
      resizeTo: window, antialias: false, background: 0x07060a,
      resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true, preference: "webgl",
      powerPreference: "high-performance",
    });
    this.app.canvas.id = "game-canvas";
    parent.appendChild(this.app.canvas);
    this.app.stage.addChild(this.world, this.lightSprite, this.glow, this.top, this.screen);
    this.world.addChild(this.mapSprite, this.decal, this.ents, this.fx, this.fogSprite);
    this.top.addChild(this.zoneG);
    this.screen.addChild(this.bossBar);
    this.ents.sortableChildren = true;
    this.lightSprite.blendMode = "multiply";
    this.glow.blendMode = "add";
    this.entPool = new Pool(this.ents); this.decalPool = new Pool(this.decal);
    this.lightPool = new Pool(this.lightRoot); this.glowPool = new Pool(this.glow);
    this.topPool = new Pool(this.top); this.screenPool = new Pool(this.screen);
    this.buildTextures();
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  private T(c: HTMLCanvasElement, linear = false) {
    const t = Texture.from(c);
    if (linear) t.source.scaleMode = "linear";
    return t;
  }

  private buildTextures() {
    const t = this.tex;
    t.light = this.T(radialCanvas(128, 0.0, "255,255,255", 1.5), true);
    t.lightSoft = this.T(radialCanvas(64, 0.0, "255,255,255", 2.4), true);
    t.pick = this.T(S.pickCanvas());
    t.arc = this.T(S.swingArcCanvas());
    for (let f = 0; f < 4; f++) {
      t["gas" + f] = this.T(S.gasCanvas(f));
      t["gasA" + f] = this.T(S.gasCanvas(f, true));
      t["puff" + f] = this.T(S.gasCanvas(f, true, 14, "#b6ff7a"));
      t["boss" + f] = this.T(S.bossCanvas(f, false));
      t["bossE" + f] = this.T(S.bossCanvas(f, true));
    }
    t.bat0 = this.T(S.batCanvas(0)); t.bat1 = this.T(S.batCanvas(1));
    t.nugget = this.T(S.nuggetCanvas());
    for (const c of ["blue", "green", "gold", "black", "red"]) t["gem_" + c] = this.T(S.gemCanvas(c));
    t.crate = this.T(S.crateCanvas());
    t.bomb = this.T(S.bombCanvas());
    t.bank = this.T(S.bankCanvas());
    t.elev0 = this.T(S.elevatorCanvas(false)); t.elev1 = this.T(S.elevatorCanvas(true));
    t.rubble = this.T(S.rubbleCanvas());
    t.sq = this.T(S.squareCanvas(2));
    t.sq1 = this.T(S.squareCanvas(1));
    t.ring = this.T(S.ringCanvas(64));
    t.shadow = this.T(radialCanvas(32, 0.3, "0,0,0", 1.2), true);
    for (const id of ["dash", "bomb", "magnet", "shield", "freeze"]) t["ic_" + id] = this.T(S.iconCanvas(id));
    // crown for the bank leader
    const [cc, cx] = makeCanvas(9, 6);
    cx.fillStyle = "#3a2204"; cx.fillRect(0, 1, 9, 5);
    cx.fillStyle = "#ffd23f"; cx.fillRect(1, 2, 7, 3); cx.fillRect(1, 1, 1, 1); cx.fillRect(4, 0, 1, 2); cx.fillRect(7, 1, 1, 1);
    cx.fillStyle = "#ff5a6a"; cx.fillRect(4, 3, 1, 1);
    t.crown = this.T(cc);
    // edge arrow
    const [ac, ax] = makeCanvas(9, 9);
    ax.fillStyle = "#1a0f04";
    for (let i = 0; i < 5; i++) ax.fillRect(i, 4 - i, 1, 1 + i * 2);
    ax.fillStyle = "#ffcf5a";
    for (let i = 1; i < 5; i++) ax.fillRect(i, 4 - i + 1, 1, Math.max(1, i * 2 - 1));
    t.arrow = this.T(ac);
  }

  private minerTexture(color: number, frame: "stand" | "walk1" | "walk2" | "hurt") {
    const key = color + frame;
    let t = this.minerTex.get(key);
    if (!t) { t = this.T(S.minerFrame(color, frame)); this.minerTex.set(key, t); }
    return t;
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (this.lightRT) this.lightRT.destroy(true);
    this.lightRT = RenderTexture.create({ width: Math.ceil(w / 2), height: Math.ceil(h / 2), resolution: 1 });
    this.lightSprite.texture = this.lightRT;
    this.lightSprite.width = w; this.lightSprite.height = h;
    this.fitZoom();
  }

  /** Integer device-pixel zoom so pixel art stays crisp. */
  private fitZoom() {
    const dpr = this.app.renderer.resolution;
    const w = window.innerWidth * dpr, h = window.innerHeight * dpr;
    const minSide = Math.min(w, h);
    let tilesShort = 12;
    if (this.sim?.mode === "classic") {
      // the whole 20x20 Classic map on screen (leave room for the HUD)
      const portrait = h > w;
      const s = Math.min((w * (portrait ? 0.98 : 0.9)) / (20 * TS), (h - (portrait ? 190 : 120) * dpr) / (20 * TS));
      this.cam.zoom = Math.max(0.5, Math.floor(s * 4) / 4) / dpr;
      return;
    }
    if (this.sim?.mode === "royale") tilesShort = 13;
    if (this.sim?.mode === "minewars") tilesShort = 13;
    if (this.sim?.mode === "deep") tilesShort = 12;
    const z = Math.max(1, Math.round(minSide / (tilesShort * TS)));
    this.cam.zoom = z / dpr;
  }

  // -------------------------------------------------------------------------
  attach(sim: AnySim) {
    this.sim = sim;
    this.particles.forEach((p) => { p.sp.visible = false; this.partFree.push(p.sp); });
    this.particles = [];
    this.floaters.forEach((f) => { f.t.visible = false; this.floaterFree.push(f.t); });
    this.floaters = [];
    this.nameTags.forEach((t) => t.destroy());
    this.nameTags.clear();
    this.labels.forEach((l) => l.t.destroy());
    this.labels.clear();
    this.hitFlash.clear();
    this.prev = new WeakMap();
    this.grid = null;
    this.fogCount = -1;
    this.shake = 0;
    this.fitZoom();
    this.syncMap();
    // prewarm miner textures so the first frame a rival appears doesn't hitch
    if (sim.mode === "minewars") {
      for (const m of sim.miners) for (const fr of ["stand", "walk1", "walk2", "hurt"] as const) this.profTexture(m.color, sim.mw[m.id].prof, fr);
      this.mwKnownKey = "";
    } else {
      const colors = sim.mode === "royale" ? sim.miners.map((m) => m.color) : [0xffb547];
      for (const c of colors) for (const fr of ["stand", "walk1", "walk2", "hurt"] as const) this.minerTexture(c, fr);
    }
    const f = this.focus();
    this.cam.x = f.x; this.cam.y = f.y;
  }

  detach() { this.sim = null; }

  private syncMap() {
    const sim = this.sim!;
    if (this.grid !== sim.grid) {
      this.grid = sim.grid;
      const g = sim.grid;
      this.theme = sim.mode === "classic" ? THEMES.classic : sim.mode === "royale" ? THEMES.royale : sim.mode === "minewars" ? THEMES.minewars
        : [THEMES.galleries, THEMES.galleries, THEMES.crystal, THEMES.crystal, THEMES.magma, THEMES.heart][(sim as DeepDiveSim).floor];
      this.setupTileExtra();
      this.oreGlow = sim.mode === "deep" && !!(sim as DeepDiveSim).upgrades.oreSense;
      this.buf = new PixBuf(g.w * TS, g.h * TS);
      paintGrid(this.buf, g, this.theme, this.oreGlow);
      g.dirty.length = 0;
      const [c, ctx] = makeCanvas(g.w * TS, g.h * TS);
      ctx.putImageData(this.buf.img, 0, 0);
      this.mapCtx = ctx;
      const old = this.mapSprite.texture;
      this.mapSprite.texture = this.T(c);
      if (old && old !== Texture.EMPTY) old.destroy(true);
      // classic fog-of-war canvas (1 px per tile, linear upscale = soft edges)
      if (sim.mode === "classic") {
        const [fc] = makeCanvas(g.w, g.h);
        this.fogCanvas = fc;
        const ft = this.T(fc, true);
        this.fogSprite.texture = ft;
        this.fogSprite.scale.set(TS);
        this.fogSprite.visible = true;
        this.fogCount = -1;
      } else this.fogSprite.visible = false;
      return;
    }
    const g = sim.grid;
    if (sim.mode === "minewars") this.syncHiddenVeins(sim);
    const want = sim.mode === "deep" && !!(sim as DeepDiveSim).upgrades.oreSense;
    if (want !== this.oreGlow) { this.oreGlow = want; paintGrid(this.buf!, g, this.theme, want); g.dirty.length = 0; this.mapCtx!.putImageData(this.buf!.img, 0, 0); this.mapSprite.texture.source.update(); return; }
    if (g.dirty.length) {
      let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
      for (const i of g.dirty) { const x = i % g.w, y = (i / g.w) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      repaintDirty(this.buf!, g, this.theme, this.oreGlow);
      x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(g.w - 1, x1 + 1); y1 = Math.min(g.h - 1, y1 + 1);
      this.mapCtx!.putImageData(this.buf!.img, 0, 0, x0 * TS, y0 * TS, (x1 - x0 + 1) * TS, (y1 - y0 + 1) * TS);
      this.mapSprite.texture.source.update();
    }
    if (sim.mode === "classic") this.syncFog(sim as ClassicSim);
  }

  private syncFog(sim: ClassicSim) {
    const ex = sim.explored;
    let n = 0;
    for (let i = 0; i < ex.length; i++) n += ex[i];
    if (n === this.fogCount) return;
    this.fogCount = n;
    const g = sim.grid;
    const ctx = this.fogCanvas!.getContext("2d")!;
    const img = ctx.createImageData(g.w, g.h);
    for (let i = 0; i < ex.length; i++) {
      img.data[i * 4] = 6; img.data[i * 4 + 1] = 5; img.data[i * 4 + 2] = 10;
      img.data[i * 4 + 3] = ex[i] ? 0 : 150;
    }
    ctx.putImageData(img, 0, 0);
    this.fogSprite.texture.source.update();
  }

  /** Called by the loop right before each sim step (for interpolation). */
  snapshot() {
    const sim = this.sim;
    if (!sim) return;
    const put = (o: { x: number; y: number }) => {
      const p = this.prev.get(o);
      if (p) { p.x = o.x; p.y = o.y; } else this.prev.set(o, { x: o.x, y: o.y });
    };
    if (sim.mode === "classic") { put(sim.player); put(sim.ghost); }
    else {
      for (const m of sim.miners) put(m);
      for (const d of sim.drops) put(d);
      if (sim.mode === "deep") { for (const g of sim.gases) put(g); for (const b of sim.bats) put(b); if (sim.boss) put(sim.boss); }
      if (sim.mode === "minewars") for (const w of sim.workers) put(w);
    }
  }
  private lp(o: { x: number; y: number }) {
    const p = this.prev.get(o);
    if (!p) return { x: o.x, y: o.y };
    const dx = o.x - p.x, dy = o.y - p.y;
    if (dx * dx + dy * dy > 4) return { x: o.x, y: o.y };
    return { x: p.x + dx * this.alpha, y: p.y + dy * this.alpha };
  }

  private focus(): { x: number; y: number } {
    const sim = this.sim!;
    if (sim.mode === "classic") return { x: sim.grid.w / 2, y: sim.grid.h / 2 };
    const m = sim.mode === "deep" ? sim.player : sim.miners[0];
    return this.lp(m);
  }

  addShake(a: number) { this.shake = Math.min(1, this.shake + a); }

  // -------------------------------------------------------------------------
  // Events → juice
  // -------------------------------------------------------------------------
  onEvents(events: SimEvent[], meId: number) {
    for (const e of events) {
      switch (e.k) {
        case "copper": {
          const big = e.amount >= 3 || e.rich;
          this.burst(e.x, e.y, big ? 10 : 5, [0xffb35a, 0xffe0a0, 0xe88a3a], 3.5, 0.5, true);
          if (e.by === meId) this.floatText(e.x, e.y - 0.3, "+" + e.amount, e.risk ? "#ff7a4a" : "#ffd27a", big ? 1.15 : 0.9);
          break;
        }
        case "diamond":
          this.burst(e.x, e.y, 26, [0xffffff, parseInt((e.color || "#9ad4ff").slice(1), 16) || 0x9ad4ff], 5, 0.8, true);
          this.floatText(e.x, e.y - 0.4, e.label, e.color || "#9ad4ff", 1.5);
          this.addShake(0.25);
          break;
        case "dig": this.burst(e.x, e.y, 2, [0x8a6a4a, 0x5a4030], 2, 0.35, false); break;
        case "break": {
          const cols = e.tile === T.Ore ? [0xe88a3a, 0x7a5434, 0xffd08a] : e.tile === T.Valve ? [0x9aa6b4, 0xff4a4a, 0x7dff9a] : [0x8a6a4a, 0x5a4030, 0xa48464];
          this.burst(e.x, e.y, e.tile === T.Valve ? 30 : 12, cols, 4, 0.6, false, 0.8);
          if (e.by === meId) this.addShake(e.tile === T.Valve ? 0.5 : 0.08);
          break;
        }
        case "swing": break;
        case "hit":
          this.burst(e.x, e.y, 10, [0xffffff, 0xffd08a, 0xff6a5a], 5, 0.4, true);
          this.hitFlash.set(e.target, this.time);
          if (e.target === meId) { this.addShake(0.45); this.flash = 0.35; }
          else if (e.by === meId) this.addShake(0.18);
          if (e.dropped > 0) this.floatText(e.x, e.y - 0.6, "-" + e.dropped, "#ff8a7a", 1);
          break;
        case "ko":
          this.burst(e.x, e.y, 34, [0xffffff, 0xff5a6a, 0xffd08a, 0x7a5434], 7, 0.9, true, 1.2);
          this.floatText(e.x, e.y - 0.8, "KO!", "#ff5a6a", 1.7);
          if (e.target === meId) { this.addShake(0.8); this.flash = 0.6; }
          else if (e.by === meId) this.addShake(0.35);
          break;
        case "respawn": this.burst(e.x, e.y, 18, [0xffffff, 0x9ad4ff], 4, 0.6, true); break;
        case "bank":
          if (Math.random() < 0.5) this.burst(e.x, e.y - 0.3, 3, [0xffd27a, 0xffffff], 3, 0.5, true, 1, -3);
          if (e.by === meId) this.bankText(e.x, e.y, e.amount);
          break;
        case "ability":
          if (e.ability === "dash") this.burst(e.x, e.y, 12, [0x6fe0ff, 0xffffff], 2.5, 0.35, true);
          if (e.ability === "shield") this.burst(e.x, e.y, 16, [0x5a9bff, 0xd6e8ff], 3, 0.5, true);
          if (e.ability === "magnet") this.burst(e.x, e.y, 16, [0xff4a5a, 0xe8eef6], 3, 0.5, true);
          break;
        case "pickupAbility":
          this.burst(e.x, e.y, 16, [0xffd27a, 0xffffff], 4, 0.6, true);
          if (e.by === meId) this.floatText(e.x, e.y - 0.6, e.ability.toUpperCase(), "#9ad4ff", 1.2);
          break;
        case "explode":
          this.burst(e.x, e.y, 40, [0xffffff, 0xffd35a, 0xff7a2a, 0x5a5a6a], 8, 0.9, true, 1.4);
          this.ringFx(e.x, e.y, e.r, 0xffb04a);
          this.addShake(0.55);
          break;
        case "freeze":
          this.burst(e.x, e.y, 30, [0xbfefff, 0x8ad8ff, 0xffffff], 5, 0.8, true);
          this.ringFx(e.x, e.y, e.r, 0x8ad8ff);
          break;
        case "shieldBlock": this.burst(e.x, e.y, 8, [0x5a9bff, 0xffffff], 3, 0.3, true); break;
        case "hurt":
          this.burst(e.x, e.y, 10, [0xff5a6a, 0xffffff], 3.5, 0.4, true);
          this.hitFlash.set(e.id, this.time);
          if (e.id === meId) { this.addShake(0.5); this.flash = 0.45; }
          break;
        case "caveIn":
          this.burst(e.x, e.y, 22, [0x8a6a4a, 0x5a4030, 0xa48464], 4, 0.8, false, 1.2);
          this.addShake(0.4);
          break;
        case "gasWake": this.burst(e.x, e.y, 14, [0x6dff9a, 0xb6ff7a], 2.5, 0.8, true); break;
        case "elevatorOpen": this.burst(e.x, e.y, 30, [0x7dff9a, 0xffffff], 5, 0.9, true); this.addShake(0.2); break;
        case "frenzy": this.addShake(0.3); this.flash = 0.25; break;
        // ---- Mine Wars
        case "vein": {
          const cols = e.coop ? [0xffe45c, 0xffffff, 0xffb547] : e.frenzy ? [0xff7a3a, 0xffd08a, 0xff4a2a] : [0xffb35a, 0xffe0a0, 0xe88a3a, 0x4fd6b0];
          this.burst(e.x, e.y, e.coop ? 14 : 8, cols, e.coop ? 5 : 3.5, 0.55, true, e.coop ? 1.2 : 1, -3.5);
          if (e.by === meId && e.coop) this.floatText(e.x, e.y - 1, "x3 TEAM!", "#ffe45c", 1.2);
          else if (e.by === meId && e.frenzy) this.floatText(e.x, e.y - 0.9, "x2", "#ff8a4a", 0.9);
          if (e.by === meId) this.addShake(0.05);
          break;
        }
        case "buy":
          this.burst(e.x, e.y - 0.4, 20, [0xffd23f, 0xffffff, 0xffb547], 4, 0.7, true);
          if (e.by === meId) this.floatText(e.x, e.y - 1.1, "-" + e.cost + " to chest", "#ffd23f", 1);
          break;
        case "ping": this.ringFx(e.x, e.y, e.r * 0.5, 0xc08aff); break;
        case "shot": {
          const n = 7;
          for (let i = 1; i <= n; i++) {
            const t = i / n;
            this.particle(e.x + (e.tx - e.x) * t, e.y + (e.ty - e.y) * t, 0, 0, e.team === 0 ? 0x9ad4ff : 0xffa08a, 0.12 + t * 0.06, 0.9, true, 0);
          }
          this.burst(e.tx, e.ty, 4, [0xffffff, 0xffd35a], 2.5, 0.25, true);
          break;
        }
        case "structHit": this.burst(e.x, e.y - 0.2, 6, [0xffffff, 0xa0a8b4, 0xffd08a], 3, 0.3, true); break;
        case "structDown":
          this.burst(e.x, e.y, 30, [0xffffff, 0xa0a8b4, 0x5d6470, 0xffd08a], 6, 0.8, true, 1.2);
          this.addShake(0.3);
          break;
      }
    }
  }

  private particle(x: number, y: number, vx: number, vy: number, color: number, life: number, size: number, glow: boolean, grav = 9) {
    if (this.particles.length > 600) return;
    let sp = this.partFree.pop();
    const layer = glow ? this.glow : this.fx;
    if (!sp) { sp = new Sprite(this.tex.sq); sp.anchor.set(0.5); }
    if (sp.parent !== layer) layer.addChild(sp);
    sp.visible = true; sp.tint = color; sp.alpha = 1; sp.blendMode = glow ? "add" : "normal";
    this.particles.push({ sp, x, y, vx, vy, life, max: life, grav, size, fade: true, spin: 0 });
  }

  burst(x: number, y: number, n: number, colors: number[], speed: number, life: number, glow: boolean, size = 1, up = -2.5) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
      this.particle(x, y, Math.cos(a) * s, Math.sin(a) * s + up, colors[i % colors.length],
        life * (0.6 + Math.random() * 0.6), size * (0.6 + Math.random() * 0.8), glow && i % 2 === 0);
    }
  }

  private ringFx(x: number, y: number, r: number, color: number) {
    const n = 28;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      this.particle(x + Math.cos(a) * 0.3, y + Math.sin(a) * 0.3, Math.cos(a) * r * 3.2, Math.sin(a) * r * 3.2, color, 0.32, 1.3, true, 0);
    }
  }

  floatText(x: number, y: number, s: string, color: string, scale = 1) {
    if (this.floaters.length > 40) { const f = this.floaters.shift()!; f.t.visible = false; this.floaterFree.push(f.t); }
    let t = this.floaterFree.pop();
    if (!t) { t = bmText(s, color); t.anchor.set(0.5); this.top.addChild(t); }
    else { if (t.text !== s) t.text = s; t.tint = tintOf(color); }
    t.visible = true; t.alpha = 1;
    t.scale.set((scale * 0.3) / Math.max(1, this.cam.zoom / 3));
    this.floaters.push({ t, x, y, vy: -1.6, life: 0.9, max: 0.9 });
  }

  private lastBankText = 0;
  private bankAcc = 0;
  private bankText(x: number, y: number, amount: number) {
    this.bankAcc += amount;
    if (this.time - this.lastBankText < 0.25) return;
    this.lastBankText = this.time;
    this.floatText(x, y - 1, "+" + this.bankAcc + (this.sim?.mode === "minewars" ? " DEPOSITED" : " BANKED"), "#8cff9a", 1);
    this.bankAcc = 0;
  }

  // -------------------------------------------------------------------------
  // Frame
  // -------------------------------------------------------------------------
  render(dt: number) {
    this.time += dt;
    const sim = this.sim;
    this.entPool.begin(); this.decalPool.begin(); this.lightPool.begin(); this.glowPool.begin(); this.topPool.begin(); this.screenPool.begin();
    this.zoneG.clear(); this.bossBar.clear();
    if (!sim) {
      this.world.visible = this.lightSprite.visible = this.glow.visible = this.top.visible = false;
      this.entPool.end(); this.decalPool.end(); this.lightPool.end(); this.glowPool.end(); this.topPool.end(); this.screenPool.end();
      return;
    }
    this.world.visible = this.lightSprite.visible = this.glow.visible = this.top.visible = true;
    this.syncMap();

    // camera
    const f = this.focus();
    const k = 1 - Math.exp(-dt * 10);
    this.cam.x += (f.x - this.cam.x) * k;
    this.cam.y += (f.y - this.cam.y) * k;
    const vw = window.innerWidth, vh = window.innerHeight;
    const z = this.cam.zoom * TS; // css px per tile
    const g = sim.grid;
    const halfW = vw / z / 2, halfH = vh / z / 2;
    let cx = this.cam.x, cy = this.cam.y;
    if (sim.mode === "classic") { cx = g.w / 2; cy = g.h / 2 - (vh > vw ? 0.6 : -0.3); }
    else {
      cx = g.w <= halfW * 2 ? g.w / 2 : Math.max(halfW, Math.min(g.w - halfW, cx));
      cy = g.h <= halfH * 2 ? g.h / 2 : Math.max(halfH, Math.min(g.h - halfH, cy));
    }
    this.shake = Math.max(0, this.shake - dt * 1.8);
    const sh = this.shake * this.shake * 0.35;
    this.shakeX = (Math.random() * 2 - 1) * sh; this.shakeY = (Math.random() * 2 - 1) * sh;
    const ox = Math.round((vw / 2 - (cx + this.shakeX) * z) * 2) / 2, oy = Math.round((vh / 2 - (cy + this.shakeY) * z) * 2) / 2;
    for (const c of [this.world, this.glow, this.top]) { c.position.set(ox, oy); c.scale.set(this.cam.zoom); }
    // light root renders into a half-res RT
    this.lightRoot.position.set(ox / 2, oy / 2);
    this.lightRoot.scale.set(this.cam.zoom / 2);

    const view = { x0: cx - halfW - 2, x1: cx + halfW + 2, y0: cy - halfH - 2, y1: cy + halfH + 2 };
    let ambient = this.theme.ambient;
    if (sim.mode === "classic") ambient = this.drawClassic(sim);
    else if (sim.mode === "deep") this.drawDeep(sim, view);
    else if (sim.mode === "minewars") ambient = this.drawMineWars(sim, view);
    else this.drawRoyale(sim, view);

    this.updateParticles(dt);
    this.updateFloaters(dt);

    // damage flash (red vignette via ambient tint)
    if (this.flash > 0) { this.flash = Math.max(0, this.flash - dt * 1.6); }

    this.entPool.end(); this.decalPool.end(); this.lightPool.end(); this.glowPool.end(); this.topPool.end(); this.screenPool.end();
    const fr = ((ambient >> 16) & 255) / 255, fg = ((ambient >> 8) & 255) / 255, fb = (ambient & 255) / 255;
    const fl = this.flash;
    this.app.renderer.render({ container: this.lightRoot, target: this.lightRT, clear: true,
      clearColor: [Math.min(1, fr + fl * 0.6), fg, fb, 1] });
  }

  private light(x: number, y: number, radius: number, color = 0xffffff, alpha = 1, soft = false) {
    const s = this.lightPool.get(soft ? this.tex.lightSoft : this.tex.light);
    s.blendMode = "add";
    s.position.set(x * TS, y * TS);
    s.scale.set((radius * 2 * TS) / (soft ? 64 : 128));
    s.tint = color; s.alpha = alpha;
  }
  private glowAt(x: number, y: number, radius: number, color: number, alpha: number) {
    const s = this.glowPool.get(this.tex.lightSoft);
    s.position.set(x * TS, y * TS);
    s.scale.set((radius * 2 * TS) / 64);
    s.tint = color; s.alpha = alpha; s.blendMode = "add";
  }

  private ent(tex: Texture, x: number, y: number, z = y, ax = 0.5, ay = 1) {
    const s = this.entPool.get(tex);
    s.anchor.set(ax, ay);
    s.position.set(Math.round(x * TS), Math.round(y * TS));
    s.zIndex = z;
    return s;
  }

  // ---- shared: miner -----------------------------------------------------------
  private drawMiner(m: Miner, tick: number, opts: { name?: string; isMe: boolean; bot?: boolean; crown?: boolean; showCarry?: boolean;
    tex?: (frame: "stand" | "walk1" | "walk2" | "hurt") => Texture; tagColor?: number; tagSuffix?: string; light?: number }) {
    if (!m.alive) return;
    const p = this.lp(m);
    const hurtT = this.hitFlash.get(m.id);
    const hurt = hurtT !== undefined && this.time - hurtT < 0.12;
    const moving = m.moving;
    const step = Math.floor(this.time * 9 + m.id) % 4;
    const frame = hurt ? "hurt" : !moving ? "stand" : step === 0 ? "walk1" : step === 2 ? "walk2" : "stand";
    const facingLeft = m.fx < -0.1;
    // shadow
    const sh = this.decalPool.get(this.tex.shadow);
    sh.position.set(p.x * TS, p.y * TS + 5); sh.scale.set(0.55, 0.25); sh.alpha = 0.6;

    const bob = !moving && Math.floor(this.time * 2 + m.id) % 2 === 0 ? 1 : 0;
    const body = opts.tex ? this.ent(opts.tex(frame), p.x, p.y + 0.42 + 1 / 16, p.y) : this.ent(this.minerTexture(m.color, frame), p.x, p.y + 0.42, p.y);
    body.position.y += bob;
    body.scale.x = facingLeft ? -1 : 1;
    if (tick < m.frozenUntil) body.tint = 0x9ad8ff;
    else if (tick < m.stunUntil) body.tint = 0xffe0a0;
    if (tick < m.invulnUntil && Math.floor(this.time * 12) % 2 === 0) body.alpha = 0.45;

    // pickaxe: rests on the shoulder, swings through an arc after a swing
    const since = (tick - m.swingTick) / 60;
    const pick = this.ent(this.tex.pick, p.x, p.y, p.y + 0.01, 0.07, 0.5);
    const baseAng = Math.atan2(m.fy, m.fx);
    let ang: number;
    if (since >= 0 && since < 0.2) {
      const t = since / 0.2;
      ang = baseAng + (facingLeft ? 1 : -1) * (1.6 - 3.0 * Math.min(1, t * 1.6));
      if (since < 0.14) {
        const arc = this.entPool.get(this.tex.arc);
        arc.anchor.set(0.19, 0.5);
        arc.position.set(p.x * TS, (p.y - 0.15) * TS);
        arc.rotation = baseAng;
        arc.scale.set(0.62);
        arc.zIndex = p.y + 0.02;
        arc.alpha = 1 - since / 0.14;
        arc.blendMode = "add";
      }
    } else {
      ang = facingLeft ? -2.3 : -0.84;
      if (m.digTile >= 0) ang += Math.sin(this.time * 30) * 0.5;
    }
    pick.position.set(p.x * TS + (facingLeft ? -2 : 2), (p.y - 0.15) * TS + bob);
    pick.rotation = ang;
    pick.scale.y = facingLeft && !(since >= 0 && since < 0.2) ? -1 : 1;

    // lamp light
    this.light(p.x + m.fx * 0.6, p.y + m.fy * 0.6 - 0.2, opts.light ?? (opts.isMe ? 4.4 : 2.8), 0xffe2b0, 1);
    this.light(p.x, p.y, 1.6, 0xffffff, 0.6, true);

    // shield bubble
    if (tick < m.shieldUntil) {
      const r = this.entPool.get(this.tex.ring);
      r.position.set(p.x * TS, (p.y - 0.2) * TS); r.scale.set(0.42 + Math.sin(this.time * 8) * 0.02);
      r.tint = 0x7ab4ff; r.alpha = 0.85; r.zIndex = p.y + 0.03;
      this.glowAt(p.x, p.y - 0.2, 1.2, 0x5a9bff, 0.45);
    }
    if (tick < m.magnetUntil) {
      const r = this.entPool.get(this.tex.ring);
      r.position.set(p.x * TS, p.y * TS);
      const rr = ((this.time * 1.5) % 1);
      r.scale.set((ROYALE.abilities.magnet.radius * 2 * TS / 64) * (1 - rr));
      r.tint = 0xff5a6a; r.alpha = rr * 0.6; r.zIndex = -1;
    }
    if (tick < m.stunUntil || tick < m.frozenUntil) {
      for (let i = 0; i < 3; i++) {
        const a = this.time * 6 + (i * Math.PI * 2) / 3;
        const s = this.entPool.get(this.tex.sq);
        s.tint = tick < m.frozenUntil ? 0xbfefff : 0xffe45c;
        s.position.set((p.x + Math.cos(a) * 0.35) * TS, (p.y - 1.05 + Math.sin(a) * 0.12) * TS);
        s.zIndex = p.y + 0.05;
      }
    }

    // name tag + carried
    if (opts.name) {
      let tag = this.nameTags.get(m.id);
      const label = opts.name + (opts.bot ? " · BOT" : "");
      if (!tag) {
        tag = bmText(label, m.color);
        tag.anchor.set(0.5, 1);
        this.top.addChild(tag);
        this.nameTags.set(m.id, tag);
      }
      tag.tint = opts.tagColor ?? m.color;
      tag.visible = true;
      const carry = opts.showCarry && m.carried > 0 ? `  ${m.carried}` : "";
      const want = label + carry + (opts.tagSuffix || "");
      if (tag.text !== want) tag.text = want;
      tag.scale.set(0.22 / Math.max(1, this.cam.zoom / 3));
      tag.position.set(p.x * TS, (p.y - (opts.tex ? 1.08 : 1.05)) * TS);
      if (opts.crown) {
        const c = this.topPool.get(this.tex.crown);
        c.position.set(p.x * TS, (p.y - 1.05) * TS - tag.height - 3);
      }
    }
  }

  private hideTagsExcept(alive: Set<number>) {
    for (const [id, t] of this.nameTags) if (!alive.has(id)) t.visible = false;
  }

  private drawDrops(drops: { x: number; y: number; amount: number; expireTick: number }[], tick: number, view: { x0: number; x1: number; y0: number; y1: number }) {
    for (const d of drops) {
      if (d.x < view.x0 || d.x > view.x1 || d.y < view.y0 || d.y > view.y1) continue;
      const p = this.lp(d);
      const s = this.ent(this.tex.nugget, p.x, p.y + 0.2, p.y - 0.2);
      const bounce = Math.abs(Math.sin(this.time * 5 + d.x * 3)) * 1.5;
      s.position.y -= bounce;
      if (d.amount > 2) s.scale.set(1.3);
      if (d.expireTick - tick < 180 && Math.floor(this.time * 8) % 2 === 0) s.alpha = 0.4;
      this.glowAt(p.x, p.y, 0.55, 0xff9a3a, 0.35);
    }
  }

  // ---- Classic -------------------------------------------------------------------
  private drawClassic(sim: ClassicSim): number {
    const g = sim.grid;
    // copper sparkles on rich copper
    for (let i = 0; i < g.copper.length; i++) {
      if (!g.copper[i] || !sim.explored[i]) continue;
      if (g.rich[i]) this.glowAt((i % g.w) + 0.5, ((i / g.w) | 0) + 0.5, 0.6, 0xffc23a, 0.35 + 0.15 * Math.sin(this.time * 4 + i));
    }
    // diamonds
    for (const d of sim.diamonds) {
      const gx = d.tx + 0.5, gy = d.ty + 0.5;
      const life = (d.despawnMs - sim.elapsedMs) / 1000;
      const s = this.ent(this.tex["gem_" + d.type.color] || this.tex.gem_blue, gx, gy + 0.3 - Math.sin(this.time * 4) * 0.08, gy);
      if (life < 1.5 && Math.floor(this.time * 10) % 2 === 0) s.alpha = 0.35;
      const col = { blue: 0x4aa8ff, green: 0x4dff8a, gold: 0xffd23f, black: 0xc8a0ff }[d.type.color] || 0xffffff;
      this.glowAt(gx, gy, 1.2, col, 0.6);
      this.light(gx, gy, 2, col, 0.8, true);
    }
    // player (point entity in the original — drawn as the miner)
    const p = this.lp(sim.player);
    const fake: Miner = {
      id: 0, color: 0xffb547, alive: true, x: sim.player.x, y: sim.player.y, fx: sim.player.fx, fy: sim.player.fy,
      moving: true, swingTick: -999, digTile: -1, frozenUntil: 0, stunUntil: 0, invulnUntil: 0, shieldUntil: 0,
      magnetUntil: 0,
    } as unknown as Miner;
    this.prev.set(fake, this.prev.get(sim.player) || { x: p.x, y: p.y });
    fake.moving = this.classicMoving(p);
    this.drawMiner(fake, sim.tick, { isMe: true });
    if (sim.magActive) {
      const r = this.entPool.get(this.tex.ring);
      r.position.set(p.x * TS, p.y * TS); r.scale.set((2 * 2 * TS) / 64); r.tint = 0xff5a6a; r.alpha = 0.5 + 0.2 * Math.sin(this.time * 10); r.zIndex = -1;
    }
    if (sim.spdActive && Math.random() < 0.6) this.particle(p.x, p.y + 0.3, (Math.random() - 0.5) * 2, -1, 0x6fe0ff, 0.3, 0.8, true, 0);
    // ghost (the gas)
    const gh = this.lp(sim.ghost);
    const fr = Math.floor(this.time * 6) % 4;
    const gs = this.ent(this.tex[(sim.frenzy ? "gasA" : "gas") + fr], gh.x, gh.y + 0.55, gh.y);
    gs.scale.set(sim.frenzy ? 1.15 : 1);
    this.glowAt(gh.x, gh.y, 1.6, sim.frenzy ? 0xff6a3a : 0x6dff9a, 0.5);
    this.light(gh.x, gh.y, 3, 0x6dff9a, 0.9);
    if (Math.random() < 0.4) this.particle(gh.x + (Math.random() - 0.5) * 0.6, gh.y + 0.2, 0, -0.6, 0x6dff9a, 0.7, 1, true, -1);
    // lighting: Classic is readable: dim ambient + explored fog already darkens unknown tiles
    this.light(p.x, p.y, 8, 0xfff0d8, 0.9);
    return sim.frenzy ? 0x8a5048 : 0x9a96a8;
  }
  private lastClassicPos = { x: 0, y: 0, moving: false, t: 0 };
  private classicMoving(p: { x: number; y: number }) {
    const l = this.lastClassicPos;
    const moved = Math.abs(p.x - l.x) + Math.abs(p.y - l.y) > 0.001;
    if (moved) l.t = this.time;
    l.x = p.x; l.y = p.y;
    return this.time - l.t < 0.1;
  }

  // ---- Deep Dive -------------------------------------------------------------------
  private drawDeep(sim: DeepDiveSim, view: { x0: number; x1: number; y0: number; y1: number }) {
    const g = sim.grid, tick = sim.tick;
    // elevator
    const e = sim.elevator;
    if (!sim.isBossFloor) {
      const s = this.decalPool.get(sim.elevatorOpen ? this.tex.elev1 : this.tex.elev0);
      s.position.set((e.x + 0.5) * TS, (e.y + 0.5) * TS);
      this.light(e.x + 0.5, e.y + 0.5, sim.elevatorOpen ? 3.2 : 1.4, sim.elevatorOpen ? 0x7dff9a : 0xff4a4a, 0.9);
      if (sim.elevatorOpen) this.glowAt(e.x + 0.5, e.y + 0.5, 1.4, 0x7dff9a, 0.4 + 0.2 * Math.sin(this.time * 5));
    }
    // ore glow (Ore Sense) + floor copper sparkle in view
    const x0 = Math.max(0, Math.floor(view.x0)), x1 = Math.min(g.w - 1, Math.ceil(view.x1));
    const y0 = Math.max(0, Math.floor(view.y0)), y1 = Math.min(g.h - 1, Math.ceil(view.y1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * g.w + x;
      if (this.oreGlow && g.tiles[i] === T.Ore) this.light(x + 0.5, y + 0.5, 1.3, 0xff9a3a, 0.55, true);
      else if (g.tiles[i] === T.Valve) { this.light(x + 0.5, y + 0.5, 1.8, 0xff4a4a, 0.8, true); this.glowAt(x + 0.5, y + 0.4, 0.7, 0xff4a4a, 0.3 + 0.2 * Math.sin(this.time * 6)); }
    }
    // cave-in warnings
    for (const c of sim.caveIns) {
      const left = (c.impactTick - sim.floorTick) / 60;
      const s = this.decalPool.get(this.tex.shadow);
      s.position.set(c.x * TS, c.y * TS); s.scale.set(1.1 - left * 0.3); s.alpha = 0.9;
      const r = this.decalPool.get(this.tex.ring);
      r.position.set(c.x * TS, c.y * TS); r.scale.set(0.5); r.tint = 0xff5a3a; r.alpha = 0.4 + 0.4 * Math.sin(this.time * 18);
      if (Math.random() < 0.3) this.particle(c.x + (Math.random() - 0.5) * 1.6, c.y - 2.5, 0, 6, 0x8a6a4a, 0.4, 0.8, false, 12);
    }
    // items
    for (const it of sim.items) {
      if (it.kind === "crate") {
        this.ent(this.tex.crate, it.x, it.y + 0.45, it.y);
        const ic = this.ent(this.tex["ic_" + it.sub], it.x, it.y - 0.5 - Math.sin(this.time * 3) * 0.08, it.y + 0.01);
        ic.scale.set(0.8);
        this.glowAt(it.x, it.y - 0.2, 0.9, 0xffd27a, 0.3);
      } else {
        this.ent(this.tex["gem_" + it.sub], it.x, it.y + 0.3 - Math.sin(this.time * 4 + it.id) * 0.08, it.y);
        const col = { blue: 0x4aa8ff, green: 0x4dff8a, gold: 0xffd23f }[it.sub] || 0xffffff;
        this.glowAt(it.x, it.y, 1.1, col, 0.55);
        this.light(it.x, it.y, 1.6, col, 0.7, true);
      }
    }
    this.drawDrops(sim.drops, tick, view);
    // bombs
    for (const b of sim.bombs) this.drawBomb(b, tick);
    // bats
    for (const b of sim.bats) {
      const p = this.lp(b);
      const fr = b.state === "roost" ? 1 : Math.floor(this.time * 12) % 2;
      const s = this.ent(this.tex["bat" + fr], p.x, p.y + 0.3, p.y + 0.5);
      if (b.vx < 0) s.scale.x = -1;
      if (tick < b.hurtUntil) s.tint = 0xff8080;
      if (b.state === "swoop") this.glowAt(p.x, p.y, 0.6, 0xff4a4a, 0.4);
    }
    // gases
    for (const gs of sim.gases) {
      const p = this.lp(gs);
      const fr = Math.floor(this.time * 6 + gs.id) % 4;
      const tex = gs.puff ? this.tex["puff" + fr] : this.tex[(gs.awake ? "gasA" : "gas") + fr];
      const s = this.ent(tex, p.x, p.y + 0.55, p.y);
      if (!gs.awake) { s.alpha = 0.55; s.scale.set(0.9 + Math.sin(this.time * 2 + gs.id) * 0.05); }
      if (tick < gs.stunUntil) s.tint = 0xa0a0ff;
      this.light(p.x, p.y, gs.awake ? 2.4 : 1.4, 0x6dff9a, gs.awake ? 0.9 : 0.5);
      this.glowAt(p.x, p.y, 1.3, 0x6dff9a, gs.awake ? 0.4 : 0.2);
      if (gs.awake && Math.random() < 0.3) this.particle(p.x + (Math.random() - 0.5) * 0.6, p.y + 0.2, 0, -0.6, 0x6dff9a, 0.6, 1, true, -1);
    }
    // boss
    if (sim.boss && !sim.boss.dead) {
      const b = sim.boss, p = this.lp(b);
      const enraged = b.hp <= 2;
      const fr = Math.floor(this.time * 5) % 4;
      const s = this.ent(this.tex[(enraged ? "bossE" : "boss") + fr], p.x, p.y + 1.0, p.y);
      s.scale.set(1 + Math.sin(this.time * 3) * 0.04);
      if (tick < b.stunUntil) s.tint = 0xa0a0ff;
      this.light(p.x, p.y, 5, enraged ? 0xff7a3a : 0x9dff6d, 1);
      this.glowAt(p.x, p.y, 2.4, enraged ? 0xff7a3a : 0x9dff6d, 0.45);
      // boss HP bar (screen space)
      const vw = window.innerWidth;
      const w = Math.min(360, vw * 0.6), x = (vw - w) / 2, y = 64;
      this.bossBar.rect(x - 3, y - 3, w + 6, 16).fill(0x140d0b);
      this.bossBar.rect(x, y, w, 10).fill(0x2a3a2a);
      const broken = sim.valves.filter((v) => v.broken).length;
      this.bossBar.rect(x, y, w * (1 - broken / sim.valves.length), 10).fill(enraged ? 0xff7a3a : 0x7dff9a);
      for (let i = 1; i < sim.valves.length; i++) this.bossBar.rect(x + (w * i) / sim.valves.length - 1, y, 2, 10).fill(0x140d0b);
    }
    // player
    const me = sim.player;
    this.drawMiner(me, tick, { isMe: true });
    const p = this.lp(me);
    this.light(p.x, p.y, sim.lightRadius, 0xffe9c8, 1);
    // pointer to elevator when open and off-screen
    if (sim.elevatorOpen && !sim.isBossFloor) this.edgeArrow(e.x + 0.5, e.y + 0.5, 0x7dff9a);
    this.hideTagsExcept(new Set());
  }

  private drawBomb(b: { x: number; y: number; sx: number; sy: number; throwTick: number; fuseTick: number; radius: number }, tick: number) {
    const flight = Math.max(1, Math.min(18, b.fuseTick - b.throwTick));
    const t = Math.min(1, (tick - b.throwTick) / flight);
    const x = b.sx + (b.x - b.sx) * t, y = b.sy + (b.y - b.sy) * t - Math.sin(t * Math.PI) * 1.2;
    const s = this.ent(this.tex.bomb, x, y + 0.3, y + 1);
    const left = (b.fuseTick - tick) / 60;
    if (left < 0.4 && Math.floor(this.time * 20) % 2 === 0) s.tint = 0xff6a5a;
    this.glowAt(x + 0.2, y - 0.3, 0.4, 0xffd35a, 0.8);
    if (t >= 1) {
      const r = this.decalPool.get(this.tex.ring);
      r.position.set(b.x * TS, b.y * TS); r.scale.set((b.radius * 2 * TS) / 64); r.tint = 0xff6a3a; r.alpha = 0.35 + 0.25 * Math.sin(this.time * 20);
    }
  }

  // ---- Royale ------------------------------------------------------------------
  private drawRoyale(sim: RoyaleSim, view: { x0: number; x1: number; y0: number; y1: number }) {
    const tick = sim.tick;
    for (const b of sim.banks) {
      const s = this.ent(this.tex.bank, b.x + 0.5, b.y + 1.05, b.y + 0.5);
      s.scale.set(1);
      const busy = sim.miners.some((m) => m.alive && tick < m.bankingUntil && (m.x - b.x - 0.5) ** 2 + (m.y - b.y - 0.5) ** 2 < 2);
      this.light(b.x + 0.5, b.y + 0.5, 3.5, 0xffd27a, 1);
      this.glowAt(b.x + 0.5, b.y + 0.3, 1.5, 0xffb04a, busy ? 0.55 : 0.3);
      const r = this.decalPool.get(this.tex.ring);
      r.position.set((b.x + 0.5) * TS, (b.y + 0.5) * TS);
      r.scale.set((ROYALE.bankRadius * 2 * TS) / 64);
      r.tint = 0xffd27a; r.alpha = busy ? 0.9 : 0.35 + 0.1 * Math.sin(this.time * 3);
    }
    for (const c of sim.crates) {
      if (c.x < view.x0 || c.x > view.x1 || c.y < view.y0 || c.y > view.y1) continue;
      this.ent(this.tex.crate, c.x, c.y + 0.45, c.y);
      const ic = this.ent(this.tex["ic_" + c.ability], c.x, c.y - 0.5 - Math.sin(this.time * 3 + c.id) * 0.08, c.y + 0.01);
      ic.scale.set(0.8);
      this.glowAt(c.x, c.y - 0.2, 0.9, 0xffd27a, 0.35);
      this.light(c.x, c.y, 1.4, 0xffd27a, 0.6, true);
    }
    this.drawDrops(sim.drops, tick, view);
    for (const b of sim.bombs) this.drawBomb(b, tick);
    const leader = sim.leaderId();
    const alive = new Set<number>();
    for (const m of sim.miners) {
      if (!m.alive) continue;
      alive.add(m.id);
      this.drawMiner(m, tick, { name: m.name, isMe: m.id === 0 && !m.isBot, bot: m.isBot, crown: m.id === leader, showCarry: true });
      if (m.carried >= 70) this.glowAt(m.x, m.y - 0.2, 0.9, 0xffb04a, 0.35);
    }
    this.hideTagsExcept(alive);

    // gas zone: green fog outside the circle + a bright edge
    const z = sim.zone;
    const W = sim.grid.w * TS, H = sim.grid.h * TS;
    const pad = 40 * TS;
    this.zoneG.rect(-pad, -pad, W + pad * 2, H + pad * 2).fill({ color: 0x2aff6a, alpha: 0.2 });
    this.zoneG.circle(z.cx * TS, z.cy * TS, z.r * TS).cut();
    this.zoneG.circle(z.cx * TS, z.cy * TS, z.r * TS).stroke({ color: 0x7dff9a, width: 2, alpha: 0.6 + 0.3 * Math.sin(this.time * 4) });
    // drifting gas wisps at the border
    for (let i = 0; i < 2; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = z.r + Math.random() * 1.5;
      const x = z.cx + Math.cos(a) * r, y = z.cy + Math.sin(a) * r;
      if (x > view.x0 && x < view.x1 && y > view.y0 && y < view.y1) this.particle(x, y, 0, -0.4, 0x6dff9a, 1.2, 2.2, true, -0.5);
    }
    // off-screen pointers to banks
    for (const b of sim.banks) this.edgeArrow(b.x + 0.5, b.y + 0.5, 0xffcf5a);
  }

  // ---- Mine Wars -----------------------------------------------------------------
  private mwKnownKey = "";
  private mwTexCache = new Map<string, Texture>();
  private mwT(key: string, make: () => HTMLCanvasElement) {
    let t = this.mwTexCache.get(key);
    if (!t) { t = this.T(make()); this.mwTexCache.set(key, t); }
    return t;
  }
  private profTexture(color: number, prof: Profession, frame: "stand" | "walk1" | "walk2" | "hurt") {
    return this.mwT(`p${color}${prof}${frame}`, () => MW.profMinerFrame(color, prof, frame));
  }

  /** Per-tile extras for the tile painter: base floor tint, vein kinds, hidden veins. */
  private setupTileExtra() {
    const sim = this.sim;
    if (!sim || sim.mode !== "minewars") { setTileExtra(null); return; }
    const g = sim.grid, n = g.w * g.h;
    const team = new Uint8Array(n), vein = new Uint8Array(n), hide = new Uint8Array(n);
    for (const b of sim.bases) for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) team[y * g.w + x] = b.team + 1;
    for (const v of sim.veins) for (const t of v.tiles) {
      vein[t] = v.kind === "coop" ? 2 : v.kind === "hidden" ? 3 : 1;
      hide[t] = sim.veinKnownTo(v, 0) ? 0 : 1;
    }
    setTileExtra({ team, vein, hide, teamColors: TEAM_COLORS.map((c) => hex(c[0])) });
    this.mwKnownKey = this.hiddenKey(sim);
  }
  private hiddenKey(sim: MineWarsSim) {
    let k = "";
    for (const v of sim.veins) if (v.kind === "hidden") k += sim.veinKnownTo(v, 0) ? "1" : "0";
    return k;
  }
  /** A hidden vein became known to the viewer → repaint it as a vein. */
  private syncHiddenVeins(sim: MineWarsSim) {
    const key = this.hiddenKey(sim);
    if (key === this.mwKnownKey) return;
    this.mwKnownKey = key;
    this.setupTileExtra();
    for (const v of sim.veins) if (v.kind === "hidden") for (const t of v.tiles) sim.grid.dirty.push(t);
  }

  private bar(x: number, y: number, w: number, frac: number, color: number, z = 0) {
    const bg = this.topPool.get(this.tex.sq1);
    bg.anchor.set(0, 0.5); bg.position.set((x - w / 2) * TS - 1, y * TS); bg.scale.set(w * TS + 2, 4); bg.tint = 0x140d0b; bg.zIndex = z;
    const fg = this.topPool.get(this.tex.sq1);
    fg.anchor.set(0, 0.5); fg.position.set((x - w / 2) * TS, y * TS); fg.scale.set(Math.max(0, w * TS * Math.min(1, frac)), 2); fg.tint = color;
  }

  private drawMineWars(sim: MineWarsSim, view: { x0: number; x1: number; y0: number; y1: number }): number {
    const tick = sim.tick, me = sim.miners[0], myTeam = sim.mw[0].team;
    const inView = (x: number, y: number, pad = 1) => x > view.x0 - pad && x < view.x1 + pad && y > view.y0 - pad && y < view.y1 + pad;
    const fr3 = Math.floor(this.time * 6) % 3;

    // --- bases: smelter, shop, turret pads
    for (const b of sim.bases) {
      const tc = TEAM_COLORS[b.team][0];
      const sm = b.smelter;
      const busy = sim.miners.some((m) => m.alive && tick < m.bankingUntil && sim.mw[m.id].team === b.team);
      this.ent(this.mwT(`sm${b.team}${fr3}`, () => MW.smelterCanvas(b.team, tc, fr3)), sm.x, sm.y + 1.0, sm.y + 0.4);
      this.light(sm.x, sm.y + 0.4, 4.5, 0xffb05a, 1);
      this.glowAt(sm.x, sm.y + 0.5, 1.3, 0xff8a2a, busy ? 0.75 : 0.4 + 0.08 * Math.sin(this.time * 5));
      const r = this.decalPool.get(this.tex.ring);
      r.position.set(sm.x * TS, sm.y * TS); r.scale.set((MINE_WARS.smelterRadius * 2 * TS) / 64);
      r.tint = b.team === myTeam ? 0xffd27a : 0xff7a6a; r.alpha = busy ? 0.95 : 0.3 + 0.1 * Math.sin(this.time * 3);
      this.ent(this.mwT(`shop${b.team}`, () => MW.shopCanvas(tc)), b.shop.x, b.shop.y + 0.8, b.shop.y);
      this.light(b.shop.x, b.shop.y, 2.6, 0xffe2b0, 0.8);
      b.turretSlots.forEach((p, i) => {
        if (sim.turrets.some((t) => t.team === b.team && t.slot === i)) return;
        const s = this.decalPool.get(this.mwT(`pad${b.team}`, () => MW.padCanvas(tc)));
        s.position.set(p.x * TS, p.y * TS);
      });
      // base lights so home is always readable
      this.light((b.x0 + b.x1 + 1) / 2, (b.y0 + b.y1 + 1) / 2, 6.5, b.team === myTeam ? 0xc8d8ff : 0xffc8c0, 0.55, true);
    }

    // --- veins (glow + reserve bars + cooperation sign)
    for (const v of sim.veins) {
      if (v.reserve <= 0 || !sim.veinKnownTo(v, 0) || !inView(v.x, v.y, 2)) continue;
      const big = v.kind === "big" || v.kind === "coop";
      const col = v.kind === "coop" ? 0xffd23f : v.kind === "hidden" ? 0xc08aff : 0xff9a3a;
      const frac = v.reserve / v.initial;
      this.light(v.x, v.y, big ? 3.2 : 1.8, col, 0.5 + 0.4 * frac, true);
      this.glowAt(v.x, v.y - 0.2, big ? 1.5 : 0.8, col, (0.18 + 0.12 * Math.sin(this.time * 3 + v.id)) * (0.4 + frac));
      if (big) this.bar(v.x, v.y - (v.kind === "coop" ? 1.55 : 1.45), 1.8, frac, col);
      if (v.kind === "coop") {
        const win = Math.round(MINE_WARS.coopWindow * 60);
        const mates = [0, 0];
        for (const [id, t] of v.lastDig) if (tick - t <= win && sim.miners[id].alive) mates[sim.mw[id].team]++;
        const on = mates[0] >= MINE_WARS.coopMinMiners || mates[1] >= MINE_WARS.coopMinMiners;
        this.label(`v${v.id}`, v.x, v.y - 1.75, on ? "x3 TEAM BONUS" : "x3 with 2 miners", on ? 0xffe45c : 0xc8b070, on ? 0.95 : 0.7);
      }
      // occasional sparkle
      if (Math.random() < (big ? 0.08 : 0.03)) this.particle(v.x + (Math.random() - 0.5) * (big ? 1.6 : 0.8), v.y + (Math.random() - 0.5) * (big ? 1.6 : 0.8), 0, -0.4, col, 0.6, 0.8, true, -0.5);
    }

    // --- loose copper (only what my team can see)
    const seenDrops = sim.drops.filter((d) => inView(d.x, d.y) && sim.teamSees(myTeam, d.x, d.y));
    this.drawDrops(seenDrops, tick, view);

    // --- dynamite
    for (const d of sim.dynamite) {
      const flight = Math.max(1, Math.min(20, d.fuseTick - d.throwTick));
      const t = Math.min(1, (tick - d.throwTick) / flight);
      const x = d.sx + (d.x - d.sx) * t, y = d.sy + (d.y - d.sy) * t - Math.sin(t * Math.PI) * 1.1;
      const s = this.ent(this.mwT("dyn", MW.dynamiteCanvas), x, y + 0.35, y + 1);
      if ((d.fuseTick - tick) / 60 < 0.4 && Math.floor(this.time * 20) % 2 === 0) s.tint = 0xff6a5a;
      this.glowAt(x + 0.05, y - 0.35, 0.45, 0xffd35a, 0.85);
      if (Math.random() < 0.5) this.particle(x + 0.05, y - 0.35, (Math.random() - 0.5) * 2, -2, 0xffd35a, 0.25, 0.6, true, 4);
      if (t >= 1) {
        const r = this.decalPool.get(this.tex.ring);
        r.position.set(d.x * TS, d.y * TS); r.scale.set((MINE_WARS.abilities.sapper.radius * 2 * TS) / 64);
        r.tint = 0xff5a3a; r.alpha = 0.35 + 0.3 * Math.sin(this.time * 22);
      }
    }

    // --- workers (carts + hired miners)
    for (const w of sim.workers) {
      if (!inView(w.x, w.y) || (w.team !== myTeam && !sim.teamSees(myTeam, w.x, w.y))) continue;
      const p = this.lp(w);
      const tc = TEAM_COLORS[w.team][0];
      if (w.kind === "cart") {
        const s = this.ent(this.mwT(`cart${w.team}${w.load > 0 ? 1 : 0}`, () => MW.cartCanvas(tc, w.load > 0)), p.x, p.y + 0.45, p.y);
        s.scale.x = w.fx < 0 ? -1 : 1;
        if (w.moving) s.position.y -= Math.floor(this.time * 10) % 2;
      } else {
        const step = Math.floor(this.time * 9 + w.id) % 4;
        const fr = !w.moving ? "stand" : step === 0 ? "walk1" : step === 2 ? "walk2" : "stand";
        const s = this.ent(this.mwT(`hire${w.team}${fr}`, () => MW.hiredFrame(tc, fr)), p.x, p.y + 0.4, p.y);
        s.scale.set(w.fx < 0 ? -0.8 : 0.8, 0.8);
        if (w.state === "dig" && Math.random() < 0.15) this.particle(p.x + w.fx * 0.4, p.y, w.fx * 1.5, -2, 0xe88a3a, 0.3, 0.7, false);
      }
      this.light(p.x, p.y, 1.6, 0xffe2b0, 0.6, true);
      const sh = this.decalPool.get(this.tex.ring);
      sh.position.set(p.x * TS, (p.y + 0.3) * TS); sh.scale.set(0.3, 0.14); sh.tint = tc; sh.alpha = 0.8;
      if (w.hp < w.maxHp) this.bar(p.x, p.y - 0.75, 0.9, w.hp / w.maxHp, w.team === myTeam ? 0x7dff9a : 0xff5a6a);
      if (w.load > 0) this.label(`w${w.id}`, p.x, p.y - 0.85, String(w.load), 0xffcf7a, 0.7);
    }

    // --- turrets
    for (const t of sim.turrets) {
      if (!inView(t.x, t.y)) continue;
      const tc = TEAM_COLORS[t.team][0];
      this.ent(this.mwT(`tb${t.team}`, () => MW.turretBaseCanvas(tc)), t.x, t.y + 0.45, t.y);
      const brl = this.ent(this.mwT("barrel", MW.turretBarrelCanvas), t.x, t.y - 0.35, t.y + 0.02, 2 / 14, 0.5);
      brl.rotation = Math.atan2(t.aimY, t.aimX);
      if (tick - t.lastShot < 5) { this.glowAt(t.x + t.aimX * 0.8, t.y - 0.35 + t.aimY * 0.8, 0.6, 0xffd35a, 0.9); }
      this.light(t.x, t.y, MINE_WARS.shop.turret.range, t.team === myTeam ? 0x9ab8ff : 0xff9a8a, 0.35, true);
      if (t.hp < t.maxHp) this.bar(t.x, t.y - 1.0, 1.1, t.hp / t.maxHp, t.team === myTeam ? 0x7dff9a : 0xff5a6a);
    }

    // --- pings (my team)
    for (const p of sim.pings) {
      if (p.team !== myTeam) continue;
      const age = (tick - (p.until - Math.round(MINE_WARS.abilities.prospector.duration * 60))) / 60;
      const r = this.decalPool.get(this.tex.ring);
      const k = (age % 1.2) / 1.2;
      r.position.set(p.x * TS, p.y * TS); r.scale.set((p.r * 2 * TS * k) / 64); r.tint = 0xc08aff; r.alpha = (1 - k) * 0.6;
      this.light(p.x, p.y, p.r, 0xd0b0ff, 0.35, true);
    }

    // --- miners (only the ones my team can see)
    const shown = new Set<number>();
    for (const m of sim.miners) {
      if (!m.alive || !sim.minerVisibleTo(myTeam, m)) continue;
      const st = sim.mw[m.id];
      const p = this.lp(m);
      const mine = m.id === 0;
      const ally = st.team === myTeam;
      shown.add(m.id);
      // team ring under the feet: gold = you, team colour otherwise
      const ring = this.decalPool.get(this.tex.ring);
      ring.position.set(p.x * TS, (p.y + 0.32) * TS); ring.scale.set(0.42, 0.2);
      ring.tint = mine ? 0xffd23f : TEAM_COLORS[st.team][0]; ring.alpha = 0.95;
      if (!ally) { const r2 = this.decalPool.get(this.tex.ring); r2.position.set(p.x * TS, (p.y + 0.32) * TS); r2.scale.set(0.47, 0.23); r2.tint = 0xff2a3a; r2.alpha = 0.6; }
      const cap = st.capacity;
      this.drawMiner(m, tick, {
        name: m.name, isMe: mine, bot: m.isBot, showCarry: true, light: ally ? 3.2 : 2.2,
        tex: (fr) => this.profTexture(m.color, st.prof, fr),
        tagColor: mine ? 0xffe45c : TEAM_COLORS[st.team][0],
        tagSuffix: st.wanted ? "  WANTED" : "",
      });
      this.bar(p.x, p.y - 0.95, 0.9, m.hp / m.maxHp, ally ? 0x7dff9a : 0xff5a6a);
      if (m.carried >= cap * MINE_WARS.heavyFrac) this.glowAt(p.x, p.y - 0.2, 0.95, 0xffb04a, 0.4);
      if (tick < st.auraUntil) {
        const a = this.entPool.get(this.tex.ring);
        a.position.set(p.x * TS, (p.y - 0.2) * TS); a.scale.set(0.45 + Math.sin(this.time * 8) * 0.02);
        a.tint = 0x7ab4ff; a.alpha = 0.8; a.zIndex = p.y + 0.03;
        this.glowAt(p.x, p.y - 0.2, 1.1, 0x5a9bff, 0.35);
      }
      if (tick < st.sprintUntil && Math.random() < 0.7) this.particle(p.x - m.fx * 0.3, p.y + 0.3, -m.fx * 2, -0.5, 0xffe0a0, 0.3, 0.8, true, 0);
      if (st.wanted) { this.glowAt(p.x, p.y - 0.4, 1.3, 0xff2a3a, 0.35 + 0.2 * Math.sin(this.time * 8)); }
      if (st.lastVeinTick > tick - 3 && Math.random() < 0.25) this.particle(p.x + m.fx * 0.6, p.y + m.fy * 0.6 - 0.2, m.fx * 2 + (Math.random() - 0.5) * 2, -2.5, 0xffb35a, 0.35, 0.8, true);
    }
    this.hideTagsExcept(shown);
    this.hideLabelsNotUsed();

    // --- vision: my team's lamps push back the dark (fog of war by light)
    for (const m of sim.miners) {
      if (!m.alive || sim.mw[m.id].team !== myTeam) continue;
      const p = this.lp(m);
      this.light(p.x, p.y, MINE_WARS.visionRadius * (m.id === 0 ? 1.05 : 0.9), 0xbfc4dc, m.id === 0 ? 0.55 : 0.4, true);
    }

    // --- pointers
    const cap = sim.mw[0].capacity;
    if (me.alive && me.carried >= cap * 0.5) this.edgeArrow(sim.bases[myTeam].smelter.x, sim.bases[myTeam].smelter.y, 0xffcf5a);
    for (const m of sim.miners) if (m.alive && sim.mw[m.id].wanted && sim.mw[m.id].team !== myTeam) this.edgeArrow(m.x, m.y, 0xff4a5a);
    return sim.frenzy ? 0x3a2622 : this.theme.ambient;
  }

  // Small world-space labels (BitmapText, pooled by key).
  private labels = new Map<string, { t: BitmapText; used: number }>();
  private labelFrame = 0;
  private label(key: string, x: number, y: number, text: string, color: number, scale = 1) {
    let l = this.labels.get(key);
    if (!l) { const t = bmText(text, color); t.anchor.set(0.5, 1); this.top.addChild(t); l = { t, used: 0 }; this.labels.set(key, l); }
    if (l.t.text !== text) l.t.text = text;
    l.t.tint = color; l.t.visible = true; l.used = this.labelFrame;
    l.t.scale.set((0.2 * scale) / Math.max(1, this.cam.zoom / 3));
    l.t.position.set(x * TS, y * TS);
  }
  private hideLabelsNotUsed() {
    for (const [, l] of this.labels) if (l.used !== this.labelFrame) l.t.visible = false;
    this.labelFrame++;
  }

  /** Arrow at the screen edge pointing to an off-screen world target. */
  private edgeArrow(wx: number, wy: number, color: number) {
    const z = this.cam.zoom * TS;
    const sx = this.world.position.x + wx * z, sy = this.world.position.y + wy * z;
    const vw = window.innerWidth, vh = window.innerHeight, m = 34;
    if (sx > m && sx < vw - m && sy > m + 40 && sy < vh - m) return;
    const cx = vw / 2, cy = vh / 2;
    const dx = sx - cx, dy = sy - cy;
    const k = Math.min((vw / 2 - m) / Math.abs(dx || 1e-6), (vh / 2 - m - 20) / Math.abs(dy || 1e-6));
    const s = this.screenPool.get(this.tex.arrow);
    s.position.set(cx + dx * k, cy + dy * k + 10);
    s.rotation = Math.atan2(dy, dx);
    s.scale.set(4);
    s.tint = color;
    s.alpha = 0.75 + 0.25 * Math.sin(this.time * 6);
  }

  private updateParticles(dt: number) {
    const ps = this.particles;
    for (let i = ps.length - 1; i >= 0; i--) {
      const p = ps[i];
      p.life -= dt;
      if (p.life <= 0) { p.sp.visible = false; this.partFree.push(p.sp); ps[i] = ps[ps.length - 1]; ps.pop(); continue; }
      p.vy += p.grav * dt;
      p.vx *= 1 - dt * 2.5; p.vy *= 1 - dt * 1.2;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.sp.position.set(p.x * TS, p.y * TS);
      const t = p.life / p.max;
      p.sp.alpha = p.fade ? Math.min(1, t * 2) : 1;
      p.sp.scale.set(p.size * (0.5 + t * 0.5));
    }
  }
  private updateFloaters(dt: number) {
    for (let i = this.floaters.length - 1; i >= 0; i--) {
      const f = this.floaters[i];
      f.life -= dt;
      if (f.life <= 0) { f.t.visible = false; this.floaterFree.push(f.t); this.floaters.splice(i, 1); continue; }
      f.y += f.vy * dt; f.vy *= 1 - dt * 3;
      f.t.position.set(f.x * TS, f.y * TS);
      f.t.alpha = Math.min(1, (f.life / f.max) * 2.5);
    }
  }
}
