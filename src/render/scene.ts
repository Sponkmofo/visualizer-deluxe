import { css, phonePalette, playerPalette, random, type Accent, type Palette, type Rgb } from './color';
import { LAYOUTS, type Format, type Layout } from './layouts';
import { bend, Pen } from './pen';
import { putText, textWidth, type Weight } from './text';

export interface Cover {
  /** Square, at most 1200 px. */
  image: HTMLCanvasElement;
  accent: Accent;
}

export interface Names {
  title: string;
  artist: string;
  album: string;
}

/** A name too long for its line, drawn once as a long strip that slides past. */
export interface TickerArt {
  strip: ImageBitmap;
  x: number;
  y: number;
  w: number;
  h: number;
  loop: number;
  fade: number;
}

/** Everything the painter needs. Plain data and bitmaps only, so it can be sent to the export worker. */
export interface Scene {
  W: number;
  H: number;
  total: number;
  /** All that never moves. Opaque for the player layouts, see-through around the phone for the mock-up. */
  still: ImageBitmap;
  tickers: TickerArt[];
  prog: { x0: number; x1: number; y: number; half: number; knob: number; timeY: number };
  digits: DigitArt;
  viz: { box: [number, number, number, number]; gap?: [number, number]; count: 48 | 42; radius: number; top: string; bottom: string };
  phone?: { backdrop: ImageBitmap; halo: ImageBitmap; noise: ImageBitmap };
}

export interface DigitArt {
  sheet: ImageBitmap;
  tile: [number, number];
  base: number; // baseline inside a tile
  widths: Record<string, number>;
}

export const GLYPHS = '0123456789:-';
export const PHASES = 4; // quarter-pixel positions
export const GLYPH_PAD = 2;

const WHITE: Rgb = [255, 255, 255];
const SS = 2; // supersampling of text and icons
const TICKER_PAD = 6;

function canvas(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This device has run out of memory for drawing.');
  return ctx;
}

/** Draws at double size and averages down, so letters look the same on every system. */
function smooth(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): CanvasRenderingContext2D {
  const big = canvas(w * SS, h * SS);
  big.scale(SS, SS);
  draw(big);
  const out = canvas(w, h);
  out.imageSmoothingQuality = 'low'; // plain bilinear: exactly the average of 2x2 pixels
  out.drawImage(big.canvas, 0, 0, w, h);
  big.canvas.width = 0; // give the memory back right away
  return out;
}

/** Repeated halving keeps large covers clean in browsers with simple scaling. */
export function shrink(src: CanvasImageSource, sx: number, sy: number, side: number, to: number): HTMLCanvasElement {
  let size = side;
  let cur: CanvasImageSource = src;
  let [x, y] = [sx, sy];
  for (;;) {
    const next = Math.max(to, Math.ceil(size / 2));
    const c = canvas(next, next);
    c.imageSmoothingQuality = 'high';
    c.drawImage(cur, x, y, size, size, 0, 0, next, next);
    if (next === to) return c.canvas;
    [cur, x, y, size] = [c.canvas, 0, 0, next];
  }
}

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

function label(L: { px: number }, color: Rgb): DigitArt {
  const probe = canvas(1, 1);
  const digit = Math.max(...[...'0123456789'].map((c) => textWidth(probe, c, 500, L.px)));
  const widths: Record<string, number> = {};
  for (const c of GLYPHS) widths[c] = c >= '0' && c <= '9' ? digit : textWidth(probe, c, 500, L.px);
  const tile: [number, number] = [Math.ceil(digit) + GLYPH_PAD * 2 + 1, L.px + 10];
  const sheet = smooth(tile[0] * GLYPHS.length, tile[1] * PHASES, (ctx) => {
    ctx.fillStyle = css(color);
    [...GLYPHS].forEach((c, i) => {
      for (let p = 0; p < PHASES; p++) {
        const x = i * tile[0] + GLYPH_PAD + p / PHASES + (widths[c] - textWidth(ctx, c, 500, L.px)) / 2;
        putText(ctx, c, x, p * tile[1] + L.px, 500, L.px);
      }
    });
  });
  return { sheet: sheet.canvas as unknown as ImageBitmap, tile, base: L.px, widths };
}

function ticker(text: string, x: number, y: number, weight: Weight, px: number, color: Rgb, width: number): TickerArt {
  const probe = canvas(1, 1);
  const loop = Math.round(textWidth(probe, text, weight, px)) + Math.round(px * 1.8);
  const w = width + TICKER_PAD;
  const h = Math.round(px * 1.35);
  const strip = smooth(loop + w + TICKER_PAD, h, (ctx) => {
    ctx.fillStyle = css(color);
    // repeated, so the loop has no seam
    for (let k = 0; k < Math.floor(w / loop) + 2; k++) putText(ctx, text, TICKER_PAD + k * loop, px, weight, px);
  });
  return { strip: strip.canvas as unknown as ImageBitmap, x: x - TICKER_PAD, y: y - px, w, h, loop, fade: Math.round(px * 0.9) };
}

/** Draws a name; shrinks it slightly if that is enough, otherwise hands it over to a ticker. */
function namer(pen: Pen, tickers: TickerArt[]) {
  return (text: string, x: number, y: number, weight: Weight, px: number, color: Rgb, max: number, centered = false) => {
    if (!text) return;
    let size = px;
    while (textWidth(pen.ctx, text, weight, size) > max && size > px * 0.85) size -= 1 / 3;
    if (textWidth(pen.ctx, text, weight, size) <= max) pen.text(x, y, text, weight, size, color, centered);
    else tickers.push(ticker(text, Math.round(centered ? x - max / 2 : x), y, weight, px, color, Math.round(max)));
  };
}

function drawPlayer(p: Pen, L: Layout, c: Palette, names: Names, tickers: TickerArt[]): void {
  const { K, head, ctrl } = L;
  const name = namer(p, tickers);

  if (head.icons) {
    p.at(head.left, head.y, K).line([[2, -8], [20, 10], [38, -8]], 5, WHITE);
    p.at(head.right, head.y, K);
    for (let i = 0; i < 3; i++) p.disc(-34 + i * 15, 0, 3.8, WHITE);
  }
  p.at(0, 0);
  const mid = head.align === 'center';
  if (names.album) {
    p.text(head.x, head.y - 16, 'PLAYING FROM ALBUM', 500, head.px[0], c.soft, mid);
    name(names.album, head.x, head.y - 9 + head.px[1], 600, head.px[1], WHITE, head.width, mid);
  }

  const [tx, ty, tpx, tw] = L.title;
  const [ax, ay, apx, aw] = L.artist;
  name(names.title, tx, ty, 700, tpx, WHITE, tw);
  name(names.artist, ax, ay, 400, apx, c.soft, aw);
  if (L.check) {
    p.at(...L.check, K).disc(0, 0, 24, c.light);
    p.line([[-11, 1], [-3, 9], [12, -7]], 4.6, c.ink);
  }
  const { x0, x1, y } = L.prog;
  p.at(0, 0).rr(x0, y - 5 * K, x1, y + 5 * K, 5 * K, c.track);

  // transport
  const w = 4.2;
  p.at(ctrl.mid, ctrl.y, K).disc(0, 0, 58, WHITE);
  for (const q of [-1, 1]) {
    p.at(ctrl.mid, ctrl.y, K).rr(q * 11.5 - 6, -22, q * 11.5 + 6, 22, 2.5, c.ink);
    p.at(ctrl.mid + q * ctrl.skip, ctrl.y, K).poly([[q * -16, -20], [q * -16, 20], [q * 16, 0]], 2.5, WHITE);
    p.rr(q * 21.5 - 3.6, -23, q * 21.5 + 3.6, 23, 2, WHITE);
  }
  p.at(ctrl.left, ctrl.y, K);
  p.line([[2, -12], [10, -12], [29, 12], [39, 12]], w, WHITE);
  p.line([[2, 12], [10, 12], [15.5, 5.5]], w, WHITE);
  p.line([[24, -5.5], [29, -12], [39, -12]], w, WHITE);
  for (const q of [-12, 12]) p.line([[33.5, q - 7], [40.5, q], [33.5, q + 7]], w, WHITE);
  p.at(ctrl.right - 40 * K, ctrl.y, K);
  p.line([...bend(11, 4, 90, 180, 9), ...bend(11, -4, 180, 270, 9), ...bend(29, -4, 270, 360, 9), ...bend(29, 4, 0, 90, 9), [20, 13]], w, WHITE);
  p.line([[26, 6], [19, 13], [26, 20]], w, WHITE);

  if (L.vol) {
    const { x0: a, x1: b, y: v } = L.vol;
    for (const x of [a + 2 * K, b - 34 * K]) p.at(x, v, K).poly([[0, -5], [6, -5], [14, -12], [14, 12], [6, 5], [0, 5]], 1.4, c.soft);
    for (const r of [8, 15]) p.arc(17, 0, r, -48, 48, 3, c.soft);
    const [from, to, t] = [a + 38 * K, b - 54 * K, 5 * K];
    p.at(0, 0).rr(from, v - t, to, v + t, t, c.track);
    p.rr(from, v - t, from + (to - from) * 0.82, v + t, t, c.soft);
  }
  if (L.card) p.at(0, 0).rr(...L.card, 30, c.card);
}

function drawArt(ctx: CanvasRenderingContext2D, cover: Cover, [x, y, size]: [number, number, number], radius: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, radius);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  const img = cover.image.width > size ? shrink(cover.image, 0, 0, cover.image.width, size) : cover.image;
  ctx.drawImage(img, x, y, size, size);
  ctx.restore();
}

/** Fixed dither: about one level up or down, so the gradient never bands after compression. */
function dither(): () => number {
  const rnd = random(3);
  return () => (rnd() - rnd()) * 0.9;
}

function playerScene(L: Layout, cover: Cover, names: Names, total: number): Scene {
  const { W, H, K } = L;
  const c = playerPalette(cover.accent);
  const tickers: TickerArt[] = [];
  const ui = smooth(W, H, (ctx) => drawPlayer(new Pen(ctx), L, c, names, tickers));
  drawArt(ui, cover, L.art, Math.round(24 * K));

  // gradient and cover shadow are computed in floating point and dithered, then the rest goes on top
  const img = ui.getImageData(0, 0, W, H);
  const px = img.data;
  const [ax, ay, n] = L.art;
  const sh = softBox(W, H, ax, ay + 14, ax + n, ay + n + 14, 24);
  const noise = dither();
  for (let y = 0, i = 0; y < H; y++) {
    const g = gradientAt(c.gradient, y / (H - 1));
    for (let x = 0; x < W; x++, i += 4) {
      const a = px[i + 3] / 255;
      const dark = 1 - 0.5 * sh.x[x] * sh.y[y];
      const d = noise();
      for (let k = 0; k < 3; k++) px[i + k] = g[k] * dark * (1 - a) + px[i + k] * a + d;
      px[i + 3] = 255;
    }
  }
  ui.putImageData(img, 0, 0);
  const pitch = (L.viz[2] - L.viz[0] - (L.vizGap ? L.vizGap[1] - L.vizGap[0] : 0)) / 48;
  return {
    W, H, total, tickers,
    still: ui.canvas as unknown as ImageBitmap,
    prog: { x0: L.prog.x0, x1: L.prog.x1, y: L.prog.y, half: 5 * K, knob: 12 * K, timeY: L.prog.y + Math.round(17 * K) + L.prog.px },
    digits: label(L.prog, c.soft),
    viz: { box: L.viz, gap: L.vizGap, count: 48, radius: pitch * 0.3, top: css(c.light), bottom: css(c.accent) },
  };
}

// ---------------------------------------------------------------- phone mock-up

const PW = 1080;
const PH = 1920;
const SCREEN = [170, 153, 913, 1764] as const;
const PHONE_ART: [number, number, number] = [209, 392, 662];
const PHONE_CARD = [195, 1556, 888, 1800] as const;
const PHONE_VIZ: [number, number, number, number] = [226, 1582, 857, 1722];

function drawBody(p: Pen): void {
  for (const [a, b, c, d] of [[127, 441, 140, 504], [127, 562, 140, 690], [127, 725, 140, 852], [942, 650, 955, 852]]) {
    p.rr(a, b, c, d, 4, [44, 41, 47]);
    p.rr(a + 2, b + 2, c - 2, d - 2, 3, [112, 106, 118]);
  }
  const metal: [number, Rgb][] = [[0, [38, 35, 41]], [2, [176, 169, 182]], [4, [120, 113, 127]], [7, [66, 61, 71]], [10, [0, 0, 0]]];
  for (const [i, col] of metal) p.rr(134 + i, 117 + i, 949 - i, 1800 - i, 128 - i, col);
}

function drawScreen(p: Pen, c: Palette, names: Names, tickers: TickerArt[]): void {
  const name = namer(p, tickers);
  p.rr(...PHONE_CARD, 26, c.card);

  // status bar
  p.text(307, 216, '9:41', 600, 33, WHITE, true);
  p.rr(423, 175, 660, 244, 34.5, [0, 0, 0]);
  p.disc(625, 209.5, 11, [13, 16, 32]);
  p.disc(625, 209.5, 5, [27, 37, 88]);
  for (let i = 0; i < 4; i++) p.rr(700 + i * 10, 209 - i * 5, 707 + i * 10, 215, 2, WHITE);
  for (const r of [19, 11.5]) p.arc(768, 214, r, 225, 315, 4.6, WHITE);
  p.disc(768, 212, 3.4, WHITE);
  p.ctx.strokeStyle = css(WHITE, 0.51);
  p.ctx.lineWidth = 2;
  p.ctx.beginPath();
  p.ctx.roundRect(803, 193, 42, 21, 6);
  p.ctx.stroke();
  p.rr(805.5, 195.5, 842.5, 211.5, 4, WHITE);
  p.rr(848, 199, 851, 208, 1.5, WHITE, 0.59);

  // header
  p.line([[208, 304], [222.5, 318], [237, 304]], 4, WHITE);
  for (let i = 0; i < 3; i++) p.disc(845 + i * 13, 310, 3, WHITE);
  if (names.album) {
    p.text(540, 296, 'PLAYING FROM ALBUM', 500, 16, c.soft, true);
    name(names.album, 540, 324, 600, 22, WHITE, 540, true);
  }

  name(names.title, 212, 1140, 700, 41, WHITE, 590);
  name(names.artist, 212, 1183, 400, 27, c.soft, 590);
  p.disc(850, 1148, 20, c.light);
  p.line([[841, 1149], [847.5, 1155.5], [860, 1142]], 3.8, c.ink);

  // transport
  const y = 1378;
  p.disc(540, y, 56, WHITE);
  p.rr(523, y - 21, 534, y + 21, 2.5, c.ink);
  p.rr(546, y - 21, 557, y + 21, 2.5, c.ink);
  p.poly([[386, y - 19], [386, y + 19], [356, y]], 2.5, WHITE);
  p.rr(347, y - 22, 353.5, y + 22, 2, WHITE);
  p.poly([[694, y - 19], [694, y + 19], [724, y]], 2.5, WHITE);
  p.rr(726.5, y - 22, 733, y + 22, 2, WHITE);
  p.line([[212, y - 11], [220, y - 11], [238, y + 11], [247, y + 11]], 3.6, WHITE);
  p.line([[212, y + 11], [220, y + 11], [225, y + 5]], 3.6, WHITE);
  p.line([[233, y - 5], [238, y - 11], [247, y - 11]], 3.6, WHITE);
  for (const q of [-11, 11]) p.line([[242, y + q - 6.5], [248.5, y + q], [242, y + q + 6.5]], 3.6, WHITE);
  p.line([...bend(842, y + 4, 90, 180, 8), ...bend(842, y - 4, 180, 270, 8), ...bend(859, y - 4, 270, 360, 8), ...bend(859, y + 4, 0, 90, 8), [850, y + 12]], 3.6, WHITE);
  p.line([[855.5, y + 5.5], [849, y + 12], [855.5, y + 18.5]], 3.6, WHITE);

  // volume and progress tracks
  const v = 1500;
  for (const x of [213, 838]) p.poly([[x, v - 4], [x + 5, v - 4], [x + 12, v - 10], [x + 12, v + 10], [x + 5, v + 4], [x, v + 4]], 1.2, c.soft);
  for (const r of [7, 13]) p.arc(852, v, r, -48, 48, 2.6, c.soft);
  p.rr(246, v - 4, 818, v + 4, 4, WHITE, 0.2745);
  p.rr(212, 1242, 869, 1250, 4, WHITE, 0.2745);
  p.rr(246, v - 4, 246 + 572 * 0.82, v + 4, 4, c.soft);
  p.rr(407, 1743, 673, 1752, 4, WHITE); // home indicator
}

/** The cover, mirrored outwards, heavily blurred and with more contrast: 300 x 300 standing for 600 x 600. */
function backdrop(cover: Cover): HTMLCanvasElement {
  const N = 300;
  const src = canvas(150, 150);
  src.drawImage(shrink(cover.image, 0, 0, cover.image.width, 150), 0, 0);
  const s = src.getImageData(0, 0, 150, 150).data;
  const mirror = (i: number) => (i < 75 ? 74 - i : i < 225 ? i - 75 : 374 - i);
  let a = new Float32Array(N * N * 3);
  let b = new Float32Array(N * N * 3);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 3; c++) a[(y * N + x) * 3 + c] = s[(mirror(y) * 150 + mirror(x)) * 4 + c];
  const R = 51;
  const kernel = Float32Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * 17 * 17)));
  const sum = kernel.reduce((p, q) => p + q);
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let [r, g, bl] = [0, 0, 0];
        for (let k = -R; k <= R; k++) {
          const px = Math.min(N - 1, Math.max(0, x + k * dx));
          const py = Math.min(N - 1, Math.max(0, y + k * dy));
          const i = (py * N + px) * 3;
          const w = kernel[k + R];
          r += a[i] * w;
          g += a[i + 1] * w;
          bl += a[i + 2] * w;
        }
        const o = (y * N + x) * 3;
        b[o] = r / sum;
        b[o + 1] = g / sum;
        b[o + 2] = bl / sum;
      }
    }
    [a, b] = [b, a];
  }
  const mean = [0, 0, 0];
  for (let i = 0; i < a.length; i++) mean[i % 3] += a[i] / (N * N);
  const out = canvas(N, N);
  const img = out.createImageData(N, N);
  for (let i = 0; i < N * N; i++) {
    for (let c = 0; c < 3; c++) img.data[i * 4 + c] = mean[c] + (a[i * 3 + c] - mean[c]) * 1.35;
    img.data[i * 4 + 3] = 255;
  }
  out.putImageData(img, 0, 0);
  return out.canvas;
}

function phoneScene(cover: Cover, names: Names, total: number): Scene {
  const c = phonePalette(cover.accent);
  const tickers: TickerArt[] = [];
  const body = smooth(PW, PH, (ctx) => drawBody(new Pen(ctx)));
  const mask = smooth(PW, PH, (ctx) => new Pen(ctx).rr(...SCREEN, 94, WHITE));
  const ui = smooth(PW, PH, (ctx) => drawScreen(new Pen(ctx), c, names, tickers));
  drawArt(ui, cover, PHONE_ART, 22);

  const img = body.getImageData(0, 0, PW, PH);
  const px = img.data;
  const m = mask.getImageData(0, 0, PW, PH).data;
  const u = ui.getImageData(0, 0, PW, PH).data;
  const [ax, ay, n] = PHONE_ART;
  const art = softBox(PW, PH, ax, ay + 14, ax + n, ay + n + 14, 26);
  const drop = softBox(PW, PH, 150, 150, 935, 1830, 42);
  const noise = dither();
  for (let y = 0, i = 0; y < PH; y++) {
    const g = gradientAt(c.gradient, Math.min(1, Math.max(0, (y - SCREEN[1]) / (SCREEN[3] - SCREEN[1] - 1))));
    for (let x = 0; x < PW; x++, i += 4) {
      const a = px[i + 3] / 255;
      const s = m[i + 3] / 255;
      const t = u[i + 3] / 255;
      const dark = 1 - 0.55 * art.x[x] * art.y[y];
      const all = 1 - (1 - a) * (1 - 0.42 * drop.x[x] * drop.y[y]); // the phone, or else its shadow on the backdrop
      const d = noise();
      for (let k = 0; k < 3; k++) {
        const screen = g[k] * dark * (1 - t) + u[i + k] * t + d;
        const solid = px[i + k] * (1 - s) + screen * s;
        px[i + k] = all > 0 ? (solid * a) / all : 0;
      }
      px[i + 3] = all * 255;
    }
  }
  body.putImageData(img, 0, 0);

  const Q = 4;
  const halo = canvas(PW / Q, PH / Q);
  const glow = softBox(PW / Q, PH / Q, 134, 117, 949, 1800, 60, Q);
  const hi = halo.createImageData(PW / Q, PH / Q);
  const grain = canvas(PW, PH);
  const gi = grain.createImageData(PW, PH);
  const rnd = random(5);
  for (let y = 0, i = 0; y < PH / Q; y++) {
    for (let x = 0; x < PW / Q; x++, i += 4) {
      for (let k = 0; k < 3; k++) hi.data[i + k] = c.accent[k];
      hi.data[i + 3] = glow.x[x] * glow.y[y] * 255;
    }
  }
  for (let i = 0; i < gi.data.length; i += 4) {
    gi.data[i] = gi.data[i + 1] = gi.data[i + 2] = Math.floor(rnd() * 3);
    gi.data[i + 3] = 255;
  }
  halo.putImageData(hi, 0, 0);
  grain.putImageData(gi, 0, 0);

  const pitch = (PHONE_VIZ[2] - PHONE_VIZ[0]) / 42;
  return {
    W: PW, H: PH, total, tickers,
    still: body.canvas as unknown as ImageBitmap,
    prog: { x0: 212, x1: 869, y: 1246, half: 4, knob: 10, timeY: 1281 },
    digits: label({ px: 20 }, c.soft),
    viz: { box: PHONE_VIZ, count: 42, radius: pitch * 0.29, top: css(c.light), bottom: css(c.accent.map((v) => Math.min(255, v * 1.12)) as Rgb) },
    phone: { backdrop: backdrop(cover) as unknown as ImageBitmap, halo: halo.canvas as unknown as ImageBitmap, noise: grain.canvas as unknown as ImageBitmap },
  };
}

/** Builds a scene. Fonts for these names must be loaded first (loadFonts). */
export async function buildScene(format: Pick<Format, 'layout'>, cover: Cover, names: Names, total: number): Promise<Scene> {
  const s = format.layout === 'phone' ? phoneScene(cover, names, total) : playerScene(LAYOUTS[format.layout], cover, names, total);
  // the builders work with canvases; the painter and the worker want bitmaps
  const freeze = (c: ImageBitmap) => createImageBitmap(c);
  s.still = await freeze(s.still);
  s.digits.sheet = await freeze(s.digits.sheet);
  for (const t of s.tickers) t.strip = await freeze(t.strip);
  if (s.phone) for (const k of ['backdrop', 'halo', 'noise'] as const) s.phone[k] = await freeze(s.phone[k]);
  return s;
}

export function closeScene(s: Scene): void {
  for (const b of [s.still, s.digits.sheet, ...s.tickers.map((t) => t.strip), ...Object.values(s.phone ?? {})]) b.close();
}
