// Tiny pixel-art toolkit: every sprite in Copper Rush 2.0 is drawn by code
// (original art, no third-party assets). Sprites are authored as character
// matrices with a palette, or painted with seeded noise.

export type Ctx = CanvasRenderingContext2D;

export function makeCanvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  return [c, ctx];
}

export function px(ctx: Ctx, x: number, y: number, color: string, w = 1, h = 1) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

/** Draw a char matrix; '.' or ' ' = transparent. */
export function drawMatrix(ctx: Ctx, rows: string[], pal: Record<string, string>, ox = 0, oy = 0, flip = false) {
  const w = rows[0].length;
  for (let y = 0; y < rows.length; y++) {
    const r = rows[y];
    for (let x = 0; x < r.length; x++) {
      const ch = r[x];
      if (ch === "." || ch === " ") continue;
      const col = pal[ch];
      if (!col) continue;
      px(ctx, ox + (flip ? w - 1 - x : x), oy + y, col);
    }
  }
}

/** Integer hash → [0,1) for stable per-tile variation. */
export function hash2(x: number, y: number, s = 0): number {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function hex(n: number) { return "#" + n.toString(16).padStart(6, "0"); }

export function shade(color: string, amt: number): string {
  // amt -1..1 : darken / lighten
  const n = parseInt(color.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt < 0) { r *= 1 + amt; g *= 1 + amt; b *= 1 + amt; }
  else { r += (255 - r) * amt; g += (255 - g) * amt; b += (255 - b) * amt; }
  return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
}

export function mix(a: string, b: string, t: number): string {
  const na = parseInt(a.slice(1), 16), nb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((na >> s) & 255) * (1 - t) + ((nb >> s) & 255) * t);
  return "#" + [ch(16), ch(8), ch(0)].map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Soft radial light texture (white → transparent), used for the lightmap. */
export function radialCanvas(size: number, inner = 0.0, color = "255,255,255", falloff = 1.6): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(size, size);
  const r = size / 2;
  const img = ctx.createImageData(size, size);
  const [cr, cg, cb] = color.split(",").map(Number);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.sqrt((x + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2) / r;
    let a = d <= inner ? 1 : Math.max(0, 1 - (d - inner) / (1 - inner));
    a = Math.pow(a, falloff);
    const i = (y * size + x) * 4;
    img.data[i] = cr; img.data[i + 1] = cg; img.data[i + 2] = cb; img.data[i + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
// Fast pixel buffer (ImageData-backed) for painting whole maps.
// ---------------------------------------------------------------------------
const colorCache = new Map<string, number>();
export function packColor(c: string): number {
  let v = colorCache.get(c);
  if (v !== undefined) return v;
  let r = 0, g = 0, b = 0, a = 255;
  if (c.startsWith("#")) {
    const n = parseInt(c.slice(1, 7), 16);
    r = (n >> 16) & 255; g = (n >> 8) & 255; b = n & 255;
  } else {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const p = m[1].split(",").map((s) => parseFloat(s));
      r = p[0]; g = p[1]; b = p[2]; a = p.length > 3 ? Math.round(p[3] * 255) : 255;
    }
  }
  v = ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
  colorCache.set(c, v);
  return v;
}

export class PixBuf {
  readonly data: Uint32Array;
  readonly img: ImageData;
  constructor(readonly w: number, readonly h: number) {
    this.img = new ImageData(w, h);
    this.data = new Uint32Array(this.img.data.buffer);
  }
  /** Opaque or alpha-blended pixel write. */
  set(x: number, y: number, color: string) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const c = packColor(color);
    const a = c >>> 24;
    const i = y * this.w + x;
    if (a === 255) { this.data[i] = c; return; }
    const d = this.data[i];
    const t = a / 255;
    const r = ((c & 255) * t + (d & 255) * (1 - t)) | 0;
    const g = (((c >> 8) & 255) * t + ((d >> 8) & 255) * (1 - t)) | 0;
    const b = (((c >> 16) & 255) * t + ((d >> 16) & 255) * (1 - t)) | 0;
    this.data[i] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  rect(x: number, y: number, w: number, h: number, color: string) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, color);
  }
}
