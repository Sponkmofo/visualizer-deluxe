import { discard, sheet, shrink } from './bitmap';
import { phonePalette, playerPalette, random, type Accent, type Rgb } from './color';
import { LAYOUTS, PHONE, type Format } from './layouts';
import { Pen } from './pen';

export interface ComposeRequest {
  layout: Format['layout'];
  /** Letters and icons on a see-through ground: the whole frame, or the phone's screen. */
  ui: ImageBitmap;
  accent: Accent;
  /** Only sent when it has changed. */
  cover: ImageBitmap | null;
}

export type ComposeReply =
  | { ok: true; still: ImageBitmap; phone?: { backdrop: ImageBitmap; halo: ImageBitmap; noise: ImageBitmap } }
  | { ok: false; message: string };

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

async function player(L: (typeof LAYOUTS)[keyof typeof LAYOUTS], ui: ImageBitmap, accent: Accent): Promise<ImageBitmap> {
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

// ---------------------------------------------------------------- phone mock-up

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
  noise: ImageData;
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
  const noise = new ImageData(256, 256);
  const rnd = random(5);
  for (let i = 0; i < noise.data.length; i += 4) {
    noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = Math.floor(rnd() * 3);
    noise.data[i + 3] = 255;
  }
  return { body, screen: Uint8Array.from({ length: PW * PH }, (_, i) => mask[i * 4 + 3]), drop: softBox(PW, PH, 150, 150, 935, 1830, 42), noise };
}

/** The cover, mirrored outwards, heavily blurred and with more contrast: 300 x 300 standing for 600 x 600. */
function backdrop(cover: ImageBitmap): ImageData {
  const N = 300;
  const R = 51;
  const s = shrink(cover, 0, 0, cover.width, 150).getContext('2d')!.getImageData(0, 0, 150, 150).data;
  const mirror = (i: number) => (i < 75 ? 74 - i : i < 225 ? i - 75 : 374 - i);
  const kernel = Float32Array.from({ length: R * 2 + 1 }, (_, i) => Math.exp(-((i - R) ** 2) / (2 * 17 * 17)));
  const sum = kernel.reduce((p, q) => p + q);
  const out = new ImageData(N, N);
  const line = new Float32Array(N + R * 2); // one row or column with its ends drawn out
  const plane = new Float32Array(N * N);
  const blur = (from: number, step: number) => {
    for (let i = 0; i < line.length; i++) line[i] = plane[from + Math.min(N - 1, Math.max(0, i - R)) * step];
    for (let i = 0; i < N; i++) {
      let v = 0;
      for (let k = 0; k <= R * 2; k++) v += line[i + k] * kernel[k];
      plane[from + i * step] = v / sum;
    }
  };
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) plane[y * N + x] = s[(mirror(y) * 150 + mirror(x)) * 4 + c];
    for (let y = 0; y < N; y++) blur(y * N, 1);
    for (let x = 0; x < N; x++) blur(x, N);
    let mean = 0;
    for (const v of plane) mean += v / (N * N);
    for (let i = 0; i < N * N; i++) out.data[i * 4 + c] = mean + (plane[i] - mean) * 1.35;
  }
  for (let i = 3; i < out.data.length; i += 4) out.data[i] = 255;
  return out;
}

async function phone(ui: ImageBitmap, accent: Accent): Promise<ComposeReply> {
  const { body, screen, drop, noise } = (shell ??= makeShell());
  const c = phonePalette(accent);
  const [sx, sy, ex, ey] = PHONE.screen;
  const [ax, ay, n] = PHONE.art;
  const [w, h] = [ex - sx, ey - sy];
  const ctx = sheet(w, h);
  ctx.drawImage(ui, 0, 0);
  drawArt(ctx, cover!, [ax - sx, ay - sy, n], 22);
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
        const d = DITHER[q & 0xffff];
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

  const Q = 4;
  const halo = new ImageData(PW / Q, PH / Q);
  const glow = softBox(PW / Q, PH / Q, 134, 117, 949, 1800, 60, Q);
  for (let y = 0, i = 0; y < PH / Q; y++) {
    for (let x = 0; x < PW / Q; x++, i += 4) {
      for (let k = 0; k < 3; k++) halo.data[i + k] = c.accent[k];
      halo.data[i + 3] = glow.x[x] * glow.y[y] * 255;
    }
  }
  blurred ??= backdrop(cover!);
  const [still, b, hl, ns] = await Promise.all([img, blurred, halo, noise].map((d) => createImageBitmap(d)));
  discard(top);
  discard(img);
  return { ok: true, still, phone: { backdrop: b, halo: hl, noise: ns } };
}

self.onmessage = async ({ data }: MessageEvent<ComposeRequest>) => {
  let reply: ComposeReply;
  try {
    if (data.cover) {
      cover?.close();
      cover = data.cover;
      blurred = null;
    }
    reply = data.layout === 'phone' ? await phone(data.ui, data.accent) : { ok: true, still: await player(LAYOUTS[data.layout], data.ui, data.accent) };
  } catch (e) {
    reply = { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  data.ui.close();
  self.postMessage(reply, { transfer: reply.ok ? [reply.still, ...Object.values(reply.phone ?? {})] : [] });
};
