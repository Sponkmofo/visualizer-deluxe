import { bitmaps, discard, sheet, shrink } from './bitmap';
import { hsv, phonePalette, playerPalette, random, type Accent, type Rgb } from './color';
import { LAYOUTS, PHONE, type Layout, type LookId } from './layouts';
import { Pen } from './pen';

export interface ComposeRequest {
  look: LookId;
  /** Letters and icons on a see-through ground: the whole frame, or the phone's screen. */
  ui: ImageBitmap;
  accent: Accent;
  /** Only sent when it has changed. */
  cover: ImageBitmap | null;
}

type Area = [x: number, y: number, w: number, h: number];

/** A background that moves all the time. `live` lists the areas where it can be seen. `noise` is a small tile that repeats. */
export type Back = { live: Area[]; noise: ImageBitmap } & (
  | { kind: 'drift'; backdrop: ImageBitmap; halo: ImageBitmap }
  | {
      kind: 'glass';
      /** The softened cover with a mirrored margin of `pad`; `side` of its pixels stand for the longer side of the frame. */
      src: ImageBitmap;
      side: number;
      pad: number;
      rib: number; // width in pixels
      shade: ImageBitmap; // the darker edges of all ribs, one pixel high
      glint: ImageBitmap; // the reflection on one rib, one pixel high
      ramp: ImageBitmap; // the light that rises behind a rib, one pixel wide
    }
  | { kind: 'lamp'; wall: ImageBitmap; glow: ImageBitmap }
);

/** The record that turns next to its sleeve. */
export interface Vinyl {
  x: number;
  y: number;
  r: number;
  hole: number; // radius of the label
  edge: number; // right edge of the sleeve that hides the rest
  disc: ImageBitmap;
  label: ImageBitmap;
  halo: ImageBitmap;
}

export interface Composed {
  /** All that never moves. See-through where a moving background shows. */
  still: ImageBitmap;
  back?: Back;
  vinyl?: Vinyl;
}

export type ComposeReply = { ok: true; made: Composed } | { ok: false; message: string };

const { W: PW, H: PH } = PHONE;

function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
}

/** A Gaussian-blurred rectangle, computed exactly as the product of two 1-D profiles. */
function softBox(W: number, H: number, x0: number, y0: number, x1: number, y1: number, sigma: number, scale = 1) {
  const edge = (n: number, a: number, b: number) =>
    Float32Array.from({ length: n }, (_, i) => {
      const p = (i + 0.5) * scale;
      return (erf((p - a) / (sigma * Math.SQRT2)) - erf((p - b) / (sigma * Math.SQRT2))) / 2;
    });
  return { x: edge(W, x0, x1), y: edge(H, y0, y1) };
}

function gradientAt(stops: [Rgb, Rgb, Rgb], t: number): Rgb {
  const [a, b, k] = t < 0.5 ? [stops[0], stops[1], t * 2] : [stops[1], stops[2], t * 2 - 1];
  return [0, 1, 2].map((c) => a[c] + (b[c] - a[c]) * k) as Rgb;
}

/** Fixed dither: about one level up or down, so the gradient never bands after compression. */
const DITHER = (() => {
  const rnd = random(3);
  return Float32Array.from({ length: 1 << 16 }, () => (rnd() - rnd()) * 0.9);
})();
const rowStart = (y: number) => (Math.imul(y + 1, 0x9e3779b1) >>> 16) & 0xffff; // no row repeats its neighbour

let cover: ImageBitmap | null = null;
let blurred: ImageData | null = null; // made from that cover when the phone format first needs it

function drawArt(ctx: OffscreenCanvasRenderingContext2D, cover: ImageBitmap, [x, y, size]: [number, number, number], radius: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  const img = cover.width > size ? shrink(cover, 0, 0, cover.width, size) : cover;
  ctx.drawImage(img, x, y, size, size);
  ctx.restore();
}

async function player(L: Layout, ui: ImageBitmap, accent: Accent): Promise<ImageBitmap> {
  const { W, H } = L;
  const { gradient } = playerPalette(accent);
  const ctx = sheet(W, H);
  ctx.drawImage(ui, 0, 0);
  drawArt(ctx, cover!, L.art, Math.round(24 * L.K));

  // gradient and cover shadow are computed in floating point and dithered, then the rest goes on top
  const img = ctx.getImageData(0, 0, W, H);
  ctx.canvas.width = 0;
  const px = img.data;
  const [ax, ay, n] = L.art;
  const sh = softBox(W, H, ax, ay + 14, ax + n, ay + n + 14, 24);
  for (let y = 0, i = 0; y < H; y++) {
    const [r, g, b] = gradientAt(gradient, y / (H - 1));
    const shade = 0.5 * sh.y[y];
    for (let x = 0, q = rowStart(y); x < W; x++, i += 4, q++) {
      const a = px[i + 3] / 255;
      const back = (1 - shade * sh.x[x]) * (1 - a);
      const d = DITHER[q & 0xffff];
      px[i] = r * back + px[i] * a + d;
      px[i + 1] = g * back + px[i + 1] * a + d;
      px[i + 2] = b * back + px[i + 2] * a + d;
      px[i + 3] = 255;
    }
  }
  const still = await createImageBitmap(img);
  discard(img);
  return still;
}

/** Hides the last bit of banding in soft light; the video encoder would otherwise show steps. */
const NOISE = (() => {
  const noise = new ImageData(256, 256);
  const rnd = random(5);
  for (let i = 0; i < noise.data.length; i += 4) {
    noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = Math.floor(rnd() * 3);
    noise.data[i + 3] = 255;
  }
  return noise;
})();

/** Gaussian blur of a plane, in place. The edges are drawn out. */
function gauss(plane: Float32Array, w: number, h: number, sigma: number): void {
  const R = Math.ceil(sigma * 3);
  const kernel = Float32Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((p, q) => p + q);
  const line = new Float32Array(Math.max(w, h) + R * 2);
  const pass = (from: number, step: number, n: number) => {
    for (let i = 0; i < n + R * 2; i++) line[i] = plane[from + Math.min(n - 1, Math.max(0, i - R)) * step];
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let k = 0; k <= R * 2; k++) v += line[i + k] * kernel[k];
      plane[from + i * step] = v / sum;
    }
  };
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  for (let x = 0; x < w; x++) pass(x, w, h);
}

/** The cover at n x n pixels. */
const small = (n: number) => shrink(cover!, 0, 0, cover!.width, n).getContext('2d')!.getImageData(0, 0, n, n).data;

/** Position in a row of n that is mirrored at both ends, again and again. */
const fold = (i: number, n: number) => {
  const m = ((i % (2 * n)) + 2 * n) % (2 * n);
  return m < n ? m : 2 * n - 1 - m;
};

/** Three blurred planes of the cover, continued as in a mirror: pixel (x, y) shows (x - left, y - top) of an n x n cover. */
function spread(w: number, h: number, n: number, left: number, top: number, sigma: number): [Float32Array, Float32Array, Float32Array] {
  const px = small(n);
  const plane = (c: number) => {
    const p = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0, row = fold(y - top, n) * n; x < w; x++, i++) p[i] = px[(row + fold(x - left, n)) * 4 + c];
    gauss(p, w, h, sigma);
    return p;
  };
  return [plane(0), plane(1), plane(2)];
}

/** The cover, mirrored outwards, heavily blurred and with more contrast: 300 x 300 standing for 600 x 600. */
function backdrop(): ImageData {
  const N = 300;
  const out = new ImageData(N, N);
  spread(N, N, 150, 75, 75, 17).forEach((plane, c) => {
    const mean = plane.reduce((p, q) => p + q) / plane.length;
    for (let i = 0; i < plane.length; i++) out.data[i * 4 + c] = mean + (plane[i] - mean) * 1.35;
  });
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return out;
}

const ease = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (6 * t - 15) + 10);
};

// ---------------------------------------------------------------- the cover from edge to edge

/** The cover fills the frame's width (or height) and melts into its own blurred, darkened reflection. */
function bleed(W: number, H: number, [ax, ay, size]: [number, number, number], melt: NonNullable<Layout['melt']>, accent: Accent): ImageData {
  const ctx = sheet(W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cover!.width > size ? shrink(cover!, 0, 0, cover!.width, size) : cover!, ax, ay, size, size);
  const img = ctx.getImageData(0, 0, W, H);
  ctx.canvas.width = 0;
  const px = img.data;

  const N = 72; // cells along the cover
  const k = N / size;
  const [w, h] = [Math.ceil(W * k) + 1, Math.ceil(H * k) + 1];
  const field = spread(w, h, N, Math.round(ax * k), Math.round(ay * k), 5.5);
  // white letters must stay readable on any cover: rich, never bright, and leaning towards the cover's main colour
  const hue = hsv(accent.h, accent.s * 0.85, 1);
  const own = 0.3 * hue[0] + 0.59 * hue[1] + 0.11 * hue[2];
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = field.map((f) => f[i]);
    const grey = 0.3 * r + 0.59 * g + 0.11 * b;
    const gain = (26 + 74 * (1 - Math.exp(-grey / 95))) / Math.max(20, grey);
    [r, g, b].forEach((v, c) => (field[c][i] = (0.45 * Math.max(0, grey + (v - grey) * 1.3) + (0.55 * grey * hue[c]) / own) * gain));
  }

  const down = melt.to === 'down';
  const span = down ? H : W;
  const line = new Float32Array(w * 3);
  for (let y = 0, i = 0; y < H; y++) {
    const fy = Math.min(h - 1.001, Math.max(0, (y + 0.5) * k - 0.5));
    const v = Math.floor(fy);
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) line[x * 3 + c] = field[c][v * w + x] + (field[c][(v + 1) * w + x] - field[c][v * w + x]) * (fy - v);
    for (let x = 0, q = rowStart(y); x < W; x++, i += 4, q++) {
      const at = down ? y : x;
      const a = ease((at - melt.from) / (melt.till - melt.from));
      const far = 1 - 0.42 * Math.max(0, (at - melt.from) / (span - melt.from));
      const fx = Math.min(w - 1.001, Math.max(0, (x + 0.5) * k - 0.5));
      const u = Math.floor(fx) * 3;
      const f = fx - Math.floor(fx);
      const d = DITHER[q & 0xffff];
      for (let c = 0; c < 3; c++) px[i + c] = px[i + c] * (1 - a) + (line[u + c] + (line[u + 3 + c] - line[u + c]) * f) * far * a + d;
      px[i + 3] = 255;
    }
  }
  return img;
}

async function full(L: Layout, ui: ImageBitmap, accent: Accent): Promise<Composed> {
  const img = bleed(L.W, L.H, L.art, L.melt!, accent);
  const ctx = sheet(L.W, L.H);
  ctx.putImageData(img, 0, 0);
  discard(img);
  ctx.drawImage(ui, 0, 0);
  const still = await createImageBitmap(ctx.canvas);
  ctx.canvas.width = 0;
  return { still };
}

// ---------------------------------------------------------------- fluted glass

/** The softened, tinted cover and the light on the ribs. Ported from the owner's `Glass`. */
async function ribs(W: number, H: number, { h, s }: Accent, live: Area[]): Promise<Back> {
  const side = 240;
  const pad = side / 8;
  const n = side + pad * 2;
  const tint = hsv(h, s * 0.75, 1);
  const floor = hsv(h, s * 0.9, 0.07);
  const planes = spread(n, n, side, pad, pad, 3.25); // soft enough that lettering does not repeat
  const src = new ImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const grey = (planes[0][i] + planes[1][i] + planes[2][i]) / 3;
    for (let c = 0; c < 3; c++) {
      const v = Math.min(255, Math.max(0, grey + (planes[c][i] - grey) * 1.35));
      src.data[i * 4 + c] = (v / 255) ** 1.25 * (0.22 + (0.48 * tint[c]) / 255) * 255 + floor[c];
    }
    src.data[i * 4 + 3] = 255;
  }
  const rib = W > H ? 40 : 36;
  const shade = new ImageData(W, 1);
  const glint = new ImageData(rib, 1);
  for (let x = 0; x < W; x++) {
    const u = (((x % rib) + 0.5) / rib) * 2 - 1; // -1..1 across a rib
    const light = 0.8 + 0.2 * Math.sqrt(1 - u * u) - 0.34 * Math.max(0, (Math.abs(u) - 0.8) / 0.2) ** 2;
    shade.data[x * 4 + 3] = (1 - light) * 255;
    if (x < rib) glint.data.set([255, 255, 255, Math.min(1, Math.exp(-(((u + 0.52) / 0.1) ** 2)) + 0.35 * Math.exp(-(((u - 0.7) / 0.07) ** 2))) * 255], x * 4);
  }
  const ramp = new ImageData(1, 256);
  const glow = hsv(h, s * 0.85, 1);
  for (let y = 0; y < 256; y++) ramp.data.set([...glow, (y / 255) ** 2 * 255], y * 4);
  const [a, b, c, d, noise] = await Promise.all([src, shade, glint, ramp, NOISE].map((x) => createImageBitmap(x)));
  return { kind: 'glass', live, noise, src: a, side, pad, rib, shade: b, glint: c, ramp: d };
}

/** The frame without the part a cover hides for good. */
function around(W: number, H: number, x: number, y: number, w: number, h: number): Area[] {
  return [[0, 0, W, y], [0, y + h, W, H - y - h], [0, y, x, h], [x + w, y, W - x - w, h]];
}

async function glass(L: Layout, ui: ImageBitmap, accent: Accent): Promise<Composed> {
  const { W, H, art } = L;
  const [ax, ay, n] = art;
  const ctx = sheet(W, H);
  ctx.drawImage(ui, 0, 0);
  drawArt(ctx, cover!, art, 22);
  const img = ctx.getImageData(0, 0, W, H);
  ctx.canvas.width = 0;
  const px = img.data;
  const sh = softBox(W, H, ax, ay + 24, ax + n, ay + n + 40, 44);
  // darker behind the names
  const across = Float32Array.from({ length: W }, (_, x) => Math.exp(-(((x + 0.5 - W / 2) / (W > H ? 620 : 520)) ** 4)));
  for (let y = 0, i = 0; y < H; y++) {
    const foot = Math.min(1, Math.max(0, (y - (ay + n - 50)) / 230));
    for (let x = 0, q = rowStart(y); x < W; x++, i += 4, q++) {
      const t = px[i + 3] / 255;
      if (t === 1) continue;
      const veil = 1 - (1 - 0.55 * sh.x[x] * sh.y[y]) * (1 - 0.62 * foot * across[x]);
      const all = 1 - (1 - veil) * (1 - t);
      const solid = all > 0 ? t / all : 0;
      for (let c = 0; c < 3; c++) px[i + c] *= solid;
      px[i + 3] = all * 255 + DITHER[q & 0xffff] * 0.6;
    }
  }
  const still = await createImageBitmap(img);
  discard(img);
  return { still, back: await ribs(W, H, accent, around(W, H, ax + 8, ay + 8, n - 16, n - 16)) };
}

// ---------------------------------------------------------------- gallery wall

/** A framed cover lit by the music. Ported from the owner's `Gallery`. */
async function gallery(L: Layout, ui: ImageBitmap, { h, s }: Accent): Promise<Composed> {
  const { W, H } = L;
  const [x, y, n] = L.art;
  const frame = 14;
  const o = 36 + frame; // mat and frame
  const wall = new ImageData(W, H);
  const paint = hsv(h, s * 0.5, 0.155);
  const sh = softBox(W, H, x - o, y - o + 34, x + n + o, y + n + o + 44, 30);
  const lx = Float32Array.from({ length: W }, (_, i) => Math.exp(-(((i - 520) / 640) ** 2)));
  for (let j = 0, i = 0; j < H; j++) {
    const ly = Math.exp(-(((j - 420) / 560) ** 2));
    for (let k = 0, q = rowStart(j); k < W; k++, i += 4, q++) {
      const light = (0.45 + 0.55 * lx[k] * ly) * (1 - 0.75 * sh.x[k] * sh.y[j]);
      const d = DITHER[q & 0xffff];
      for (let c = 0; c < 3; c++) wall.data[i + c] = paint[c] * light + d;
      wall.data[i + 3] = 255;
    }
  }

  // light in the cover's own colours, spilling out from behind the frame
  const Q = 8;
  const [w, hh] = [W / Q, H / Q];
  const glow = new ImageData(w, hh);
  const g = 100;
  const [bx, by, bn] = [Math.round((x - g) / Q), Math.round((y - g) / Q), Math.round((n + 2 * g) / Q)];
  const art = small(bn);
  const mask = softBox(w, hh, x - g, y - g, x + n + g, y + n + g, 165, Q);
  const hue = hsv(h, s, 1);
  for (let c = 0; c < 3; c++) {
    const plane = new Float32Array(w * hh);
    for (let j = 0; j < bn; j++) for (let i = 0; i < bn; i++) if (j + by >= 0 && j + by < hh && i + bx >= 0) plane[(j + by) * w + i + bx] = art[(j * bn + i) * 4 + c];
    gauss(plane, w, hh, 150 / Q);
    for (let j = 0, i = 0; j < hh; j++) for (let k = 0; k < w; k++, i++) glow.data[i * 4 + c] = (0.35 * plane[i] + 0.65 * hue[c] * mask.x[k] * mask.y[j]) * 0.8;
  }
  for (let i = 3; i < glow.data.length; i += 4) glow.data[i] = 255;

  const ctx = sheet(W, H);
  ctx.drawImage(ui, 0, 0);
  const rect = (inset: number, fill: string, thick = 0) => {
    ctx.fillStyle = fill;
    const a = x - o + inset;
    const b = y - o + inset;
    const side = n + 2 * o - 2 * inset;
    ctx.fillRect(a, b, side, thick || side);
  };
  const css = (c: Rgb) => `rgb(${c.map(Math.round).join(' ')})`;
  const wood = hsv(h, s * 0.3, 0.07);
  const mat = hsv(h, s * 0.05, 0.93);
  rect(0, css(wood));
  rect(0, css(wood.map((v) => v + 38) as Rgb), 3);
  ctx.fillStyle = css(wood.map((v) => v + 16) as Rgb);
  ctx.fillRect(x - o, y - o + 3, 2, n + 2 * o - 3);
  rect(frame, css(mat));
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = css(mat.map((v) => v * (0.72 + (0.28 * i) / 6)) as Rgb);
    ctx.fillRect(x - o + frame, y - o + frame + i, n + 2 * (o - frame), 1);
  }
  rect(o - 2, css(hsv(h, s * 0.1, 0.7)));
  drawArt(ctx, cover!, L.art, 0);
  const [still, a, b, noise] = await Promise.all([createImageBitmap(ctx.canvas), createImageBitmap(wall), createImageBitmap(glow), createImageBitmap(NOISE)]);
  ctx.canvas.width = 0;
  discard(wall);
  return { still, back: { kind: 'lamp', live: around(W, H, x - o, y - o, n + 2 * o, n + 2 * o), noise, wall: a, glow: b } };
}

// ---------------------------------------------------------------- the record

async function record(L: Layout, ui: ImageBitmap, accent: Accent): Promise<Composed> {
  const { W, H } = L;
  const [ax, ay, n] = L.art;
  const { h, s } = accent;
  const edge = ax + n;
  const [x, y, r, hole] = [edge + 58, ay + n / 2, 268, 96];
  const stops: [Rgb, Rgb, Rgb] = [hsv(h, s * 0.9, 0.46), hsv(h, s * 0.95, 0.27), hsv(h, s * 0.88, 0.1)];

  const ctx = sheet(W, H);
  ctx.drawImage(ui, 0, 0);
  drawArt(ctx, cover!, L.art, 6);
  const img = ctx.getImageData(0, 0, W, H);
  ctx.canvas.width = 0;
  const px = img.data;
  const sh = softBox(W, H, ax, ay + 22, edge, ay + n + 30, 30);
  for (let j = 0, i = 0; j < H; j++) {
    for (let k = 0, q = rowStart(j); k < W; k++, i += 4, q++) {
      const g = Math.min(1, Math.max(0, j / (H - 1) + (0.16 * (W / 2 - k)) / W)); // lit from the record's side
      const m = g < 0.5 ? g * 2 : g * 2 - 1;
      const [from, to] = g < 0.5 ? [stops[0], stops[1]] : [stops[1], stops[2]];
      const a = px[i + 3] / 255;
      const far = Math.hypot(k - x, j - y - 26) - r;
      const under = 0.5 * (1 - ease((far + 50) / 110)); // the record's own shadow
      const light = (1 - 0.6 * sh.x[k] * sh.y[j]) * (1 - under) * (1 - a);
      const d = DITHER[q & 0xffff];
      for (let c = 0; c < 3; c++) px[i + c] = (from[c] + (to[c] - from[c]) * m) * light + px[i + c] * a + d;
      px[i + 3] = 255;
    }
  }

  // the disc: grooves, gaps between songs, and light that stays put while the record turns
  const D = r * 2 + 4;
  const disc = sheet(D, D);
  const mid = D / 2;
  const ring = (radius: number, width: number, style: string | CanvasGradient) => {
    disc.beginPath();
    disc.arc(mid, mid, radius, 0, Math.PI * 2);
    disc.lineWidth = width;
    disc.strokeStyle = style;
    disc.stroke();
  };
  disc.beginPath();
  disc.arc(mid, mid, r, 0, Math.PI * 2);
  disc.fillStyle = '#0b0b0d';
  disc.fill();
  const rnd = random(9);
  for (let q = hole + 16; q < r - 8; q += 2.5) ring(q, 1.1, `rgb(255 255 255 / ${0.025 + 0.05 * rnd()})`);
  for (const q of [0.52, 0.68, 0.83]) ring(r * q, 3.5, '#060607');
  const shine = disc.createConicGradient(0, mid, mid);
  const light = hsv(h, s * 0.45, 1).map(Math.round).join(' ');
  for (const [at, a] of [[0, 0.04], [0.07, 0], [0.15, 0.05], [0.185, 0.34], [0.22, 0.05], [0.3, 0], [0.56, 0], [0.66, 0.05], [0.695, 0.26], [0.73, 0.05], [0.82, 0], [0.9, 0.17], [0.94, 0.05], [1, 0.04]]) shine.addColorStop(at, `rgb(${light} / ${a})`);
  ring((r + hole) / 2 + 4, r - hole - 14, shine);
  ring(r - 1, 2, `rgb(${light} / 0.32)`);
  ring(hole + 4, 8, '#070708');

  const label = sheet(hole * 2, hole * 2);
  label.beginPath();
  label.arc(hole, hole, hole - 0.5, 0, Math.PI * 2);
  label.clip();
  label.imageSmoothingQuality = 'high';
  label.drawImage(shrink(cover!, 0, 0, cover!.width, hole * 2), 0, 0);
  label.beginPath();
  label.arc(hole, hole, hole - 1.5, 0, Math.PI * 2);
  label.strokeStyle = 'rgb(0 0 0 / 0.45)';
  label.lineWidth = 3;
  label.stroke();
  label.beginPath();
  label.arc(hole, hole, 9, 0, Math.PI * 2);
  label.fillStyle = '#0b0b0d';
  label.fill();
  label.lineWidth = 2;
  label.strokeStyle = 'rgb(255 255 255 / 0.4)';
  label.stroke();

  const Z = 4;
  const size = Math.ceil((r * 2 + 260) / Z);
  const halo = new ImageData(size, size);
  const hue = hsv(h, s * 0.95, 1);
  for (let j = 0, i = 0; j < size; j++) {
    for (let k = 0; k < size; k++, i += 4) {
      const far = Math.hypot((k + 0.5) * Z - (size * Z) / 2, (j + 0.5) * Z - (size * Z) / 2) - r;
      const past = ease(((k + 0.5) * Z - (size * Z) / 2 + x - edge) / 120); // no hard edge where the sleeve begins
      halo.data.set([...hue, (far < 0 ? 1 : (1 - ease(far / 126)) ** 1.4) * 190 * past], i);
    }
  }
  const [still, a, b, c] = await Promise.all([createImageBitmap(img), createImageBitmap(disc.canvas), createImageBitmap(label.canvas), createImageBitmap(halo)]);
  discard(img);
  return { still, vinyl: { x, y, r, hole, edge, disc: a, label: b, halo: c } };
}

// ---------------------------------------------------------------- phone mock-up

/** The backdrop shows only outside these edges; the phone itself is solid between y 246 and 1670. */
const AROUND_PHONE: Area[] = [[0, 0, PW, 246], [0, 1670, PW, PH - 1670], [0, 246, 136, 1424], [946, 246, PW - 946, 1424]];

function drawBody(p: Pen): void {
  for (const [a, b, c, d] of [[127, 441, 140, 504], [127, 562, 140, 690], [127, 725, 140, 852], [942, 650, 955, 852]]) {
    p.rr(a, b, c, d, 4, [44, 41, 47]);
    p.rr(a + 2, b + 2, c - 2, d - 2, 3, [112, 106, 118]);
  }
  const metal: [number, Rgb][] = [[0, [38, 35, 41]], [2, [176, 169, 182]], [4, [120, 113, 127]], [7, [66, 61, 71]], [10, [0, 0, 0]]];
  for (const [i, col] of metal) p.rr(134 + i, 117 + i, 949 - i, 1800 - i, 128 - i, col);
}

/** What never changes: the phone's body, which part of it is screen, and its shadow. */
interface Shell {
  body: Uint8ClampedArray;
  screen: Uint8Array;
  drop: { x: Float32Array; y: Float32Array };
}
let shell: Shell | null = null;

function makeShell(): Shell {
  const draw = (paint: (p: Pen) => void) => {
    const big = sheet(PW * 2, PH * 2);
    big.scale(2, 2);
    paint(new Pen(big));
    const out = sheet(PW, PH);
    out.imageSmoothingQuality = 'low';
    out.drawImage(big.canvas, 0, 0, PW, PH);
    big.canvas.width = 0;
    const { data } = out.getImageData(0, 0, PW, PH);
    out.canvas.width = 0;
    return data;
  };
  const body = draw(drawBody);
  const mask = draw((p) => p.rr(...PHONE.screen, 94, [255, 255, 255]));
  return { body, screen: Uint8Array.from({ length: PW * PH }, (_, i) => mask[i * 4 + 3]), drop: softBox(PW, PH, 150, 150, 935, 1830, 42) };
}

async function phone(look: LookId, ui: ImageBitmap, accent: Accent): Promise<Composed> {
  const { body, screen, drop } = (shell ??= makeShell());
  const c = phonePalette(accent);
  const [sx, sy, ex, ey] = PHONE.screen;
  const [ax, ay, n] = PHONE.art;
  const [w, h] = [ex - sx, ey - sy];
  const ctx = sheet(w, h);
  const [fx, fy, fn] = PHONE.fullArt;
  const photo = look === 'phoneFull' ? bleed(w, h, [fx - sx, fy - sy, fn], { to: 'down', from: 560, till: 850 }, accent) : null;
  if (photo) {
    ctx.putImageData(photo, 0, 0);
    discard(photo);
    const dim = ctx.createLinearGradient(0, 0, 0, 170); // keeps the clock readable
    dim.addColorStop(0, 'rgb(0 0 0 / 0.6)');
    dim.addColorStop(1, 'rgb(0 0 0 / 0)');
    ctx.fillStyle = dim;
    ctx.fillRect(0, 0, w, 170);
  }
  ctx.drawImage(ui, 0, 0);
  if (!photo) drawArt(ctx, cover!, [ax - sx, ay - sy, n], 22);
  const top = ctx.getImageData(0, 0, w, h);
  const u = top.data;
  ctx.canvas.width = 0;

  const img = new ImageData(PW, PH);
  const px = img.data;
  const art = softBox(PW, PH, ax, ay + 14, ax + n, ay + n + 14, 26);
  for (let y = 0, i = 0, j = 0; y < PH; y++) {
    const [r, g, b] = gradientAt(c.gradient, Math.min(1, Math.max(0, (y - sy) / (h - 1))));
    const inside = y >= sy && y < ey;
    for (let x = 0, q = rowStart(y); x < PW; x++, i += 4, j++, q++) {
      const a = body[i + 3] / 255;
      const all = 1 - (1 - a) * (1 - 0.42 * drop.x[x] * drop.y[y]); // the phone, or else its shadow on the backdrop
      if (all <= 0) continue;
      const s = screen[j] / 255;
      const cover = a / all;
      let [p0, p1, p2] = [body[i] * (1 - s), body[i + 1] * (1 - s), body[i + 2] * (1 - s)];
      if (s > 0) {
        const o = inside && x >= sx && x < ex ? ((y - sy) * w + x - sx) * 4 : -1;
        const t = o < 0 ? 0 : u[o + 3] / 255;
        const back = (1 - 0.55 * art.x[x] * art.y[y]) * (1 - t);
        const d = photo ? 0 : DITHER[q & 0xffff]; // already in the photo
        p0 += (r * back + (t && u[o] * t) + d) * s;
        p1 += (g * back + (t && u[o + 1] * t) + d) * s;
        p2 += (b * back + (t && u[o + 2] * t) + d) * s;
      }
      px[i] = p0 * cover;
      px[i + 1] = p1 * cover;
      px[i + 2] = p2 * cover;
      px[i + 3] = all * 255;
    }
  }

  const still = await createImageBitmap(img);
  discard(top);
  discard(img);
  if (look === 'phoneGlass') return { still, back: await ribs(PW, PH, accent, AROUND_PHONE) };

  const Q = 4;
  const halo = new ImageData(PW / Q, PH / Q);
  const glow = softBox(PW / Q, PH / Q, 134, 117, 949, 1800, 60, Q);
  for (let y = 0, i = 0; y < PH / Q; y++) {
    for (let x = 0; x < PW / Q; x++, i += 4) {
      for (let k = 0; k < 3; k++) halo.data[i + k] = c.accent[k];
      halo.data[i + 3] = glow.x[x] * glow.y[y] * 255;
    }
  }
  blurred ??= backdrop();
  const [a, b, noise] = await Promise.all([blurred, halo, NOISE].map((d) => createImageBitmap(d)));
  return { still, back: { kind: 'drift', live: AROUND_PHONE, noise, backdrop: a, halo: b } };
}

async function compose({ look, ui, accent }: ComposeRequest): Promise<Composed> {
  if (look === 'phone' || look === 'phoneFull' || look === 'phoneGlass') return phone(look, ui, accent);
  const L: Layout = LAYOUTS[look];
  switch (L.kind) {
    case 'player':
      return { still: await player(L, ui, accent) };
    case 'full':
      return full(L, ui, accent);
    case 'glass':
      return glass(L, ui, accent);
    case 'gallery':
      return gallery(L, ui, accent);
    case 'record':
      return record(L, ui, accent);
  }
}

self.onmessage = async ({ data }: MessageEvent<ComposeRequest>) => {
  let reply: ComposeReply;
  try {
    if (data.cover) {
      cover?.close();
      cover = data.cover;
      blurred = null;
    }
    reply = { ok: true, made: await compose(data) };
  } catch (e) {
    reply = { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  data.ui.close();
  self.postMessage(reply, { transfer: reply.ok ? bitmaps(reply.made) : [] });
};
