// WebAudio sound: every effect is synthesized (oscillators + filtered noise),
// so there are no audio files and no licensing questions. A small procedural
// music loop runs on its own scheduler with an intensity control.

type Wave = OscillatorType;

export class SoundSystem {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfxBus!: GainNode;
  private musicBus!: GainNode;
  private noiseBuf!: AudioBuffer;
  sfxOn = localStorage.getItem("cr2.sfx") !== "0";
  musicOn = localStorage.getItem("cr2.music") !== "0";
  private last = new Map<string, number>();
  private musicTimer: number | null = null;
  private musicStep = 0;
  private nextNoteTime = 0;
  intensity = 0; // 0 calm .. 1 frantic
  private theme: "menu" | "classic" | "deep" | "royale" | "minewars" = "menu";

  /** Must be called from a user gesture (browser autoplay policy). */
  unlock() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain(); this.master.gain.value = 0.8; this.master.connect(this.ctx.destination);
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    comp.connect(this.master);
    this.sfxBus = this.ctx.createGain(); this.sfxBus.gain.value = this.sfxOn ? 0.7 : 0; this.sfxBus.connect(comp);
    this.musicBus = this.ctx.createGain(); this.musicBus.gain.value = this.musicOn ? 0.32 : 0; this.musicBus.connect(comp);
    const n = this.ctx.sampleRate;
    this.noiseBuf = this.ctx.createBuffer(1, n, n);
    const d = this.noiseBuf.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) >>> 0; d[i] = (s / 2147483648) - 1; }
    this.startMusic();
  }

  setSfx(on: boolean) { this.sfxOn = on; localStorage.setItem("cr2.sfx", on ? "1" : "0"); if (this.ctx) this.sfxBus.gain.value = on ? 0.7 : 0; }
  setMusic(on: boolean) { this.musicOn = on; localStorage.setItem("cr2.music", on ? "1" : "0"); if (this.ctx) this.musicBus.gain.value = on ? 0.32 : 0; }
  setTheme(t: SoundSystem["theme"]) { this.theme = t; this.intensity = 0; }

  // ---- primitives ------------------------------------------------------------
  private tone(freq: number, dur: number, opt: { type?: Wave; vol?: number; slide?: number; delay?: number; attack?: number; bus?: GainNode } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + (opt.delay || 0);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = opt.type || "square";
    o.frequency.setValueAtTime(freq, t);
    if (opt.slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * opt.slide), t + dur);
    const v = opt.vol ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + (opt.attack ?? 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(opt.bus || this.sfxBus);
    o.start(t); o.stop(t + dur + 0.02);
  }
  private noise(dur: number, opt: { vol?: number; freq?: number; q?: number; type?: BiquadFilterType; slide?: number; delay?: number; bus?: GainNode } = {}) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + (opt.delay || 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.5 + Math.random();
    const f = this.ctx.createBiquadFilter();
    f.type = opt.type || "lowpass";
    f.frequency.setValueAtTime(opt.freq || 1200, t);
    if (opt.slide) f.frequency.exponentialRampToValueAtTime(Math.max(40, (opt.freq || 1200) * opt.slide), t + dur);
    f.Q.value = opt.q || 0.7;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(opt.vol ?? 0.3, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(opt.bus || this.sfxBus);
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.02);
  }
  /** Rate limit identical sounds (60 copper pickups in a frame = one sound). */
  private gate(key: string, ms: number) {
    const now = performance.now();
    if ((this.last.get(key) || 0) + ms > now) return false;
    this.last.set(key, now);
    return true;
  }

  // ---- game sounds -----------------------------------------------------------
  play(kind: string, p: { combo?: number; amount?: number; mine?: boolean; tile?: number } = {}) {
    if (!this.ctx || !this.sfxOn) return;
    switch (kind) {
      case "copper": {
        if (!this.gate("copper", 45)) return;
        const c = Math.min(p.combo || 0, 24);
        const f = 880 * Math.pow(2, (c % 12) / 12) * (c >= 12 ? 1.5 : 1);
        this.tone(f, 0.08, { type: "square", vol: 0.09 });
        this.tone(f * 1.5, 0.1, { type: "triangle", vol: 0.08, delay: 0.035 });
        break;
      }
      case "diamond":
        [0, 4, 7, 12, 16].forEach((s, i) => this.tone(988 * Math.pow(2, s / 12), 0.16, { type: "triangle", vol: 0.12, delay: i * 0.05 }));
        break;
      case "combo":
        [0, 7, 12].forEach((s, i) => this.tone(660 * Math.pow(2, s / 12), 0.12, { type: "square", vol: 0.07, delay: i * 0.04 }));
        break;
      case "dig": if (this.gate("dig", 110)) this.noise(0.06, { vol: 0.18, freq: 900, q: 2, type: "bandpass" }); break;
      case "break":
        if (!this.gate("break", 50)) return;
        this.noise(0.16, { vol: 0.35, freq: 700, slide: 0.3 });
        this.tone(140, 0.12, { type: "triangle", vol: 0.18, slide: 0.5 });
        if (p.tile === 2) this.tone(1320, 0.09, { type: "square", vol: 0.06, delay: 0.04 });
        break;
      case "swing": if (this.gate("swing", 60)) this.noise(0.11, { vol: 0.12, freq: 2600, q: 1.4, type: "bandpass", slide: 0.4 }); break;
      case "hit":
        this.noise(0.12, { vol: 0.4, freq: 1400, slide: 0.25 });
        this.tone(220, 0.14, { type: "square", vol: 0.12, slide: 0.45 });
        break;
      case "ko":
        this.noise(0.4, { vol: 0.4, freq: 1800, slide: 0.1 });
        [0, -3, -7, -12].forEach((s, i) => this.tone(440 * Math.pow(2, s / 12), 0.12, { type: "square", vol: 0.1, delay: i * 0.07 }));
        break;
      case "bank":
        if (!this.gate("bank", 70)) return;
        this.tone(1568, 0.06, { type: "square", vol: 0.06 });
        this.tone(2093, 0.08, { type: "triangle", vol: 0.06, delay: 0.03 });
        break;
      case "ability": this.tone(520, 0.18, { type: "sawtooth", vol: 0.08, slide: 2.2 }); break;
      case "pickup": [0, 5, 9].forEach((s, i) => this.tone(740 * Math.pow(2, s / 12), 0.1, { type: "triangle", vol: 0.1, delay: i * 0.05 })); break;
      case "explode":
        this.noise(0.6, { vol: 0.7, freq: 900, slide: 0.08 });
        this.tone(90, 0.45, { type: "sine", vol: 0.35, slide: 0.4 });
        break;
      case "freeze":
        [0, 3, 7, 10, 14].forEach((s, i) => this.tone(1760 * Math.pow(2, s / 12), 0.2, { type: "sine", vol: 0.06, delay: i * 0.03 }));
        this.noise(0.4, { vol: 0.1, freq: 6000, type: "highpass" });
        break;
      case "shield": this.tone(1200, 0.18, { type: "triangle", vol: 0.12, slide: 0.8 }); this.tone(1800, 0.14, { type: "sine", vol: 0.08 }); break;
      case "hurt": this.tone(300, 0.25, { type: "sawtooth", vol: 0.14, slide: 0.4 }); this.noise(0.15, { vol: 0.25, freq: 900 }); break;
      case "frenzy":
        for (let i = 0; i < 4; i++) { this.tone(880, 0.1, { type: "square", vol: 0.08, delay: i * 0.16 }); this.tone(660, 0.1, { type: "square", vol: 0.08, delay: i * 0.16 + 0.08 }); }
        break;
      case "warn": this.tone(1046, 0.07, { type: "square", vol: 0.07 }); break;
      case "caveWarn": if (this.gate("cave", 300)) this.noise(0.7, { vol: 0.22, freq: 180, slide: 1.6 }); break;
      case "caveIn": this.noise(0.5, { vol: 0.5, freq: 400, slide: 0.15 }); this.tone(70, 0.4, { type: "sine", vol: 0.3, slide: 0.6 }); break;
      case "gasWake": this.tone(110, 0.6, { type: "sawtooth", vol: 0.1, slide: 0.7, attack: 0.1 }); this.tone(116, 0.6, { type: "sawtooth", vol: 0.08, slide: 0.7, attack: 0.1 }); break;
      case "elevator": [0, 4, 7, 12].forEach((s, i) => this.tone(523 * Math.pow(2, s / 12), 0.22, { type: "triangle", vol: 0.12, delay: i * 0.09 })); break;
      case "zone": this.tone(196, 0.8, { type: "sawtooth", vol: 0.1, attack: 0.2 }); this.tone(247, 0.8, { type: "sawtooth", vol: 0.07, attack: 0.2 }); break;
      case "levelup": [0, 4, 7, 11, 14].forEach((s, i) => this.tone(587 * Math.pow(2, s / 12), 0.2, { type: "square", vol: 0.08, delay: i * 0.06 })); break;
      case "win": [0, 4, 7, 12, 7, 12, 16].forEach((s, i) => this.tone(523 * Math.pow(2, s / 12), 0.24, { type: "square", vol: 0.09, delay: i * 0.11 })); break;
      case "lose": [7, 4, 0, -5].forEach((s, i) => this.tone(392 * Math.pow(2, s / 12), 0.3, { type: "triangle", vol: 0.12, delay: i * 0.16 })); break;
      case "click": this.tone(1500, 0.04, { type: "square", vol: 0.05 }); break;
      // ---- Mine Wars
      case "vein": if (this.gate("vein", 70)) { this.tone(1320 + Math.min(6, p.amount || 3) * 60, 0.07, { type: "triangle", vol: 0.1 }); this.tone(1980, 0.05, { type: "sine", vol: 0.05, delay: 0.03 }); } break;
      case "buy": [0, 7, 12, 16].forEach((st, i) => this.tone(880 * Math.pow(2, st / 12), 0.09, { type: "square", vol: 0.07, delay: i * 0.045 })); this.tone(220, 0.25, { type: "triangle", vol: 0.12 }); break;
      case "ping": this.tone(1600, 0.5, { type: "sine", vol: 0.12, slide: 0.98 }); this.tone(2400, 0.35, { type: "sine", vol: 0.05, delay: 0.12 }); break;
      case "wanted": [0, 1, 0, 1].forEach((st, i) => this.tone(st ? 740 : 988, 0.12, { type: "sawtooth", vol: 0.07, delay: i * 0.13 })); break;
      case "shot": if (this.gate("shot", 90)) { this.noise(0.08, { vol: 0.2, freq: 1800, q: 1.2, type: "bandpass" }); this.tone(260, 0.08, { type: "square", vol: 0.06, slide: 0.5 }); } break;
      case "start": [0, 7, 12].forEach((s, i) => this.tone(392 * Math.pow(2, s / 12), 0.14, { type: "square", vol: 0.08, delay: i * 0.07 })); break;
    }
  }

  // ---- music -------------------------------------------------------------------
  private startMusic() {
    if (!this.ctx || this.musicTimer !== null) return;
    this.nextNoteTime = this.ctx.currentTime + 0.1;
    this.musicTimer = window.setInterval(() => this.schedule(), 50);
  }
  private schedule() {
    if (!this.ctx) return;
    if (document.hidden) { this.nextNoteTime = this.ctx.currentTime + 0.1; return; }
    const bpm = { menu: 92, classic: 132, deep: 104, royale: 124, minewars: 112 }[this.theme] + this.intensity * 24;
    const step = 60 / bpm / 4;
    while (this.nextNoteTime < this.ctx.currentTime + 0.15) {
      this.note(this.musicStep, this.nextNoteTime);
      this.nextNoteTime += step;
      this.musicStep = (this.musicStep + 1) % 64;
    }
  }
  private note(s: number, t: number) {
    if (!this.musicOn || !this.ctx) return;
    const ctx = this.ctx;
    // minor pentatonic over a i–VI–VII–i progression (A minor-ish)
    const roots = { menu: [45, 41, 43, 40], classic: [45, 41, 43, 45], deep: [38, 34, 36, 33], royale: [43, 39, 41, 38], minewars: [40, 36, 38, 35] }[this.theme];
    const root = roots[Math.floor(s / 16) % 4];
    const scale = [0, 3, 5, 7, 10, 12, 15];
    const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
    const play = (freq: number, dur: number, type: Wave, vol: number) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(this.musicBus); o.start(t); o.stop(t + dur + 0.05);
    };
    // bass on 8ths
    if (s % 2 === 0) play(mtof(root - 12 + (s % 8 === 6 ? 7 : 0)), 0.18, "triangle", 0.35);
    // kick-ish thump
    if (s % 4 === 0 && this.theme !== "menu") {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(0.4, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      o.connect(g); g.connect(this.musicBus); o.start(t); o.stop(t + 0.2);
    }
    // Mine Wars: war drums (low toms on a marching pattern)
    if (this.theme === "minewars" && [0, 3, 6, 8, 11, 14].includes(s % 16)) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      const f0 = s % 16 === 8 ? 110 : 82;
      o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f0 * 0.55, t + 0.18);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.28 + this.intensity * 0.1, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g); g.connect(this.musicBus); o.start(t); o.stop(t + 0.25);
    }
    // hat
    if (s % 2 === 1 && (this.intensity > 0.3 || this.theme === "classic")) {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
      const f = ctx.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 7000;
      const g = ctx.createGain(); g.gain.setValueAtTime(0.06, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      src.connect(f); f.connect(g); g.connect(this.musicBus); src.start(t, (s * 0.013) % 0.9); src.stop(t + 0.05);
    }
    // arpeggio lead: deterministic pattern from the step
    const pat = [0, 2, 4, 2, 5, 4, 2, 1, 0, 2, 4, 6, 5, 4, 2, 3];
    const density = this.theme === "menu" ? 4 : this.intensity > 0.5 ? 1 : 2;
    if (s % density === 0) {
      const deg = pat[(s / density) % pat.length | 0];
      play(mtof(root + 12 + scale[deg]), 0.14, "square", 0.05 + this.intensity * 0.03);
    }
    // pad on bar start
    if (s % 16 === 0) { play(mtof(root + 3), 1.6, "sine", 0.06); play(mtof(root + 7), 1.6, "sine", 0.05); }
  }
}

export const audio = new SoundSystem();
