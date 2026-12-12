// Input: keyboard + floating analog joystick + 2 action buttons (+ a SHOP button in Mine Wars).
// Produces one PlayerInput per sim tick. Touch controls appear on the first
// touch (or on coarse-pointer devices) and never block the keyboard.

import type { PlayerInput } from "../sim/core/types";

export class Input {
  private keys = new Set<string>();
  private joyId: number | null = null;
  private joyOx = 0; private joyOy = 0; private joyX = 0; private joyY = 0;
  private aTouch = false; private bTouch = false;
  private aQueued = false; private bQueued = false;
  touchMode = false;
  enabled = true;
  onPause: () => void = () => {};
  onRestart: () => void = () => {};
  onKey: (code: string) => void = () => {};
  onShop: () => void = () => {};
  /** Digit1/Digit2 double as A/B; Mine Wars turns this off (digits buy in the shop). */
  digitsAsActions = true;

  readonly root: HTMLElement;
  private knob: HTMLElement;
  private base: HTMLElement;
  private btnA: HTMLElement;
  private btnB: HTMLElement;
  private btnC: HTMLElement;

  constructor(parent: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "touch";
    this.root.innerHTML = `
      <div class="joy-zone"></div>
      <div class="joy-base"><div class="joy-knob"></div></div>
      <button class="tbtn tbtn-a" aria-label="Action A"><span class="tlabel">DIG</span></button>
      <button class="tbtn tbtn-b" aria-label="Action B"><span class="tlabel">USE</span></button>
      <button class="tbtn tbtn-c" aria-label="Shop" hidden><span class="tlabel">SHOP</span></button>`;
    parent.appendChild(this.root);
    this.base = this.root.querySelector(".joy-base")!;
    this.knob = this.root.querySelector(".joy-knob")!;
    this.btnA = this.root.querySelector(".tbtn-a")!;
    this.btnB = this.root.querySelector(".tbtn-b")!;
    this.btnC = this.root.querySelector(".tbtn-c")!;
    this.btnC.addEventListener("pointerdown", (e) => { e.preventDefault(); this.onShop(); });

    window.addEventListener("keydown", (e) => {
      if (e.repeat) { if (this.isGameKey(e.code)) e.preventDefault(); return; }
      if (this.isGameKey(e.code)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === "Space" || e.code === "KeyJ" || (e.code === "Digit1" && this.digitsAsActions)) this.aQueued = true;
      if (e.code === "ShiftLeft" || e.code === "ShiftRight" || e.code === "KeyK" || (e.code === "Digit2" && this.digitsAsActions)) this.bQueued = true;
      if (e.code === "Escape" || e.code === "KeyP") this.onPause();
      if (e.code === "KeyR") this.onRestart();
      this.onKey(e.code);
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => { this.keys.clear(); this.releaseJoy(); this.aTouch = this.bTouch = false; });

    const zone = this.root.querySelector(".joy-zone") as HTMLElement;
    zone.addEventListener("pointerdown", (e) => this.joyDown(e));
    window.addEventListener("pointermove", (e) => this.joyMove(e), { passive: false });
    window.addEventListener("pointerup", (e) => this.joyUp(e));
    window.addEventListener("pointercancel", (e) => this.joyUp(e));
    this.bindButton(this.btnA, (v) => { this.aTouch = v; if (v) this.aQueued = true; });
    this.bindButton(this.btnB, (v) => { this.bTouch = v; if (v) this.bQueued = true; });

    if (matchMedia("(pointer: coarse)").matches) this.setTouchMode(true);
    window.addEventListener("touchstart", () => this.setTouchMode(true), { passive: true, once: true });
  }

  private isGameKey(c: string) {
    return ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "ShiftLeft", "ShiftRight"].includes(c);
  }

  setTouchMode(v: boolean) {
    this.touchMode = v;
    document.body.classList.toggle("is-touch", v);
  }

  setLabels(a: string, b: string, bReady = true, aReady = true) {
    const la = this.btnA.querySelector(".tlabel")!, lb = this.btnB.querySelector(".tlabel")!;
    if (la.textContent !== a) la.textContent = a;
    if (lb.textContent !== b) { lb.textContent = b; this.btnB.classList.toggle("long", b.length > 6); }
    this.btnB.classList.toggle("off", !bReady);
    this.btnA.classList.toggle("off", !aReady);
  }

  /** Mine Wars shop button: hidden in other modes; dimmed when not in base. */
  setShopButton(visible: boolean, enabled = true, open = false) {
    this.btnC.hidden = !visible;
    this.btnC.classList.toggle("off", !enabled);
    this.btnC.classList.toggle("open", open);
  }

  setVisible(v: boolean) { this.root.style.display = v ? "" : "none"; if (!v) this.releaseJoy(); }

  private bindButton(el: HTMLElement, set: (v: boolean) => void) {
    const ids = new Set<number>();
    el.addEventListener("pointerdown", (e) => { e.preventDefault(); ids.add(e.pointerId); el.setPointerCapture?.(e.pointerId); el.classList.add("down"); set(true); });
    const up = (e: PointerEvent) => { if (!ids.delete(e.pointerId)) return; if (ids.size === 0) { el.classList.remove("down"); set(false); } };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("lostpointercapture", up);
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private joyDown(e: PointerEvent) {
    if (this.joyId !== null) return;
    e.preventDefault();
    this.setTouchMode(true);
    this.joyId = e.pointerId;
    this.joyOx = this.joyX = e.clientX;
    this.joyOy = this.joyY = e.clientY;
    this.base.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    this.base.classList.add("on");
    this.knob.style.transform = `translate(0px, 0px)`;
  }
  private joyMove(e: PointerEvent) {
    if (e.pointerId !== this.joyId) return;
    e.preventDefault();
    this.joyX = e.clientX; this.joyY = e.clientY;
    const R = this.radius();
    let dx = this.joyX - this.joyOx, dy = this.joyY - this.joyOy;
    const l = Math.sqrt(dx * dx + dy * dy);
    // floating: if the finger drags past the rim, the base follows it
    if (l > R * 1.25) {
      const k = (l - R * 1.25) / l;
      this.joyOx += dx * k; this.joyOy += dy * k;
      dx = this.joyX - this.joyOx; dy = this.joyY - this.joyOy;
      this.base.style.transform = `translate(${this.joyOx}px, ${this.joyOy}px)`;
    }
    const kl = Math.min(1, Math.sqrt(dx * dx + dy * dy) / R);
    const ang = Math.atan2(dy, dx);
    this.knob.style.transform = `translate(${Math.cos(ang) * kl * R}px, ${Math.sin(ang) * kl * R}px)`;
  }
  private joyUp(e: PointerEvent) { if (e.pointerId === this.joyId) this.releaseJoy(); }
  private releaseJoy() {
    this.joyId = null;
    this.base.classList.remove("on");
  }
  private radius() { return Math.max(38, Math.min(64, Math.min(innerWidth, innerHeight) * 0.11)); }

  /** Sample once per sim tick. */
  sample(): PlayerInput {
    if (!this.enabled) { this.aQueued = this.bQueued = false; return { mx: 0, my: 0, a: false, b: false }; }
    let mx = 0, my = 0;
    const k = this.keys;
    if (k.has("KeyA") || k.has("ArrowLeft")) mx -= 1;
    if (k.has("KeyD") || k.has("ArrowRight")) mx += 1;
    if (k.has("KeyW") || k.has("ArrowUp")) my -= 1;
    if (k.has("KeyS") || k.has("ArrowDown")) my += 1;
    if (mx && my) { mx *= Math.SQRT1_2; my *= Math.SQRT1_2; }
    if (this.joyId !== null) {
      const R = this.radius();
      let dx = (this.joyX - this.joyOx) / R, dy = (this.joyY - this.joyOy) / R;
      const l = Math.sqrt(dx * dx + dy * dy);
      if (l < 0.16) { dx = 0; dy = 0; }
      else {
        // rescale past the dead zone, clamp to 1; slight curve for fine control
        const m = Math.min(1, (l - 0.16) / 0.7);
        const s = (0.35 + 0.65 * m) / l;
        dx *= s; dy *= s;
        if (m >= 1) { const n = Math.sqrt(dx * dx + dy * dy); dx /= n; dy /= n; }
      }
      mx = dx; my = dy;
    }
    const dg = this.digitsAsActions;
    const a = k.has("Space") || k.has("KeyJ") || (dg && k.has("Digit1")) || this.aTouch || this.aQueued;
    const b = k.has("ShiftLeft") || k.has("ShiftRight") || k.has("KeyK") || (dg && k.has("Digit2")) || this.bTouch || this.bQueued;
    this.aQueued = this.bQueued = false;
    return { mx, my, a, b };
  }
}
