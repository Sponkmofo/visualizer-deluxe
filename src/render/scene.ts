import { bitmaps, shrink } from './bitmap';
import { css, hsv, phonePalette, playerPalette, type Accent, type Palette, type Rgb } from './color';
import type { Back, Composed, ComposeReply, ComposeRequest, Vinyl } from './compose.worker';
import { LAYOUTS, PHONE, type Layout, type LookId } from './layouts';
import { bend, Pen } from './pen';
import { putText, textWidth, type Weight } from './text';

export { shrink };

export interface Cover {
  /** Square, at most 1200 px. */
  image: HTMLCanvasElement | OffscreenCanvas;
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
  /** All that never moves. See-through where a moving background shows. */
  still: ImageBitmap;
  back?: Back;
  vinyl?: Vinyl;
  tickers: TickerArt[];
  prog: {
    x0: number;
    x1: number;
    y: number;
    half: number;
    knob: number; // 0: no knob
    time: { y: number; left: [x: number, right: boolean]; right: [x: number, right: boolean] };
    /** The right-hand time is the song's length instead of what is left. */
    length: boolean;
  };
  digits: DigitArt;
  viz: Spectrum | null;
}

export interface Spectrum {
  /** bars: from the bottom of the box. line: one glowing line. ring: around the record. */
  kind: 'bars' | 'line' | 'ring';
  box: [number, number, number, number];
  count: 48 | 42;
  radius: number;
  top: string;
  bottom: string;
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

type Moving = (() => Promise<TickerArt>)[];

const WHITE: Rgb = [255, 255, 255];
const SS = 2; // supersampling of text and icons
const TICKER_PAD = 6;

function canvas(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This device has run out of memory for drawing.');
  return ctx;
}

const BAND = 256; // rows drawn at once
let band: CanvasRenderingContext2D | null = null;

/**
 * Draws at double size and averages down, so letters look the same on every system. Works in bands on one
 * small canvas that is used again: a whole double-size frame is 33 MB, and a few of those can close the page on a phone.
 * `draw` runs once per band.
 */
async function smooth(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): Promise<ImageBitmap> {
  band ??= canvas(1080 * SS, BAND * SS);
  if (band.canvas.width < w * SS) band.canvas.width = w * SS;
  const out = canvas(w, h);
  out.imageSmoothingQuality = 'low'; // plain bilinear: exactly the average of 2x2 pixels
  for (let y = 0; y < h; y += BAND) {
    const rows = Math.min(BAND, h - y);
    band.save();
    band.clearRect(0, 0, band.canvas.width, band.canvas.height);
    band.scale(SS, SS);
    band.translate(0, -y);
    draw(band);
    band.restore();
    out.drawImage(band.canvas, 0, 0, w * SS, rows * SS, 0, y, w, rows);
  }
  const art = await createImageBitmap(out.canvas);
  out.canvas.width = 0; // phones run out of memory if this waits for the browser to tidy up
  return art;
}

async function label(L: { px: number }, color: Rgb): Promise<DigitArt> {
  const probe = canvas(1, 1);
  const digit = Math.max(...[...'0123456789'].map((c) => textWidth(probe, c, 500, L.px)));
  const widths: Record<string, number> = {};
  for (const c of GLYPHS) widths[c] = c >= '0' && c <= '9' ? digit : textWidth(probe, c, 500, L.px);
  const tile: [number, number] = [Math.ceil(digit) + GLYPH_PAD * 2 + 1, L.px + 10];
  const sheet = await smooth(tile[0] * GLYPHS.length, tile[1] * PHASES, (ctx) => {
    ctx.fillStyle = css(color);
    [...GLYPHS].forEach((c, i) => {
      for (let p = 0; p < PHASES; p++) {
        const x = i * tile[0] + GLYPH_PAD + p / PHASES + (widths[c] - textWidth(ctx, c, 500, L.px)) / 2;
        putText(ctx, c, x, p * tile[1] + L.px, 500, L.px);
      }
    });
  });
  return { sheet, tile, base: L.px, widths };
}

async function ticker(text: string, x: number, y: number, weight: Weight, px: number, color: Rgb, width: number): Promise<TickerArt> {
  const probe = canvas(1, 1);
  const loop = Math.round(textWidth(probe, text, weight, px)) + Math.round(px * 1.8);
  const w = width + TICKER_PAD;
  const h = Math.round(px * 1.35);
  const strip = await smooth(loop + w + TICKER_PAD, h, (ctx) => {
    ctx.fillStyle = css(color);
    // repeated, so the loop has no seam
    for (let k = 0; k < Math.floor(w / loop) + 2; k++) putText(ctx, text, TICKER_PAD + k * loop, px, weight, px);
  });
  return { strip, x: x - TICKER_PAD, y: y - px, w, h, loop, fade: Math.round(px * 0.9) };
}

/** The pen with letters, which only the page can draw. */
class TextPen extends Pen {
  constructor(override readonly ctx: CanvasRenderingContext2D) {
    super(ctx);
  }

  text(x: number, y: number, text: string, weight: Weight, px: number, fill: Rgb, centered = false): void {
    this.ctx.fillStyle = css(fill);
    putText(this.ctx, text, centered ? x - textWidth(this.ctx, text, weight, px) / 2 : x, y, weight, px);
  }
}

/** Draws a name; shrinks it slightly if that is enough, otherwise hands it over to a ticker. */
function namer(pen: TextPen, tickers: Moving) {
  return (text: string, x: number, y: number, weight: Weight, px: number, color: Rgb, max: number, centered = false) => {
    if (!text) return;
    const least = px * (px > 64 ? 0.55 : 0.85); // big titles have room to shrink
    let size = px;
    while (textWidth(pen.ctx, text, weight, size) > max && size > least) size -= 1 / 3;
    if (textWidth(pen.ctx, text, weight, size) <= max) pen.text(x, y, text, weight, size, color, centered);
    else tickers.push(() => ticker(text, Math.round(centered ? x - max / 2 : x), y, weight, px, color, Math.round(max)));
  };
}

function transport(p: TextPen, { ctrl, K }: Layout, ink: Rgb): void {
  if (!ctrl) return;
  const w = 4.2;
  p.at(ctrl.mid, ctrl.y, K).disc(0, 0, 58, WHITE);
  for (const q of [-1, 1]) {
    p.at(ctrl.mid, ctrl.y, K).rr(q * 11.5 - 6, -22, q * 11.5 + 6, 22, 2.5, ink);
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
}

function tick(p: TextPen, { check, K }: Layout, disc: Rgb, ink: Rgb): void {
  if (!check) return;
  p.at(...check, K).disc(0, 0, 24, disc);
  p.line([[-11, 1], [-3, 9], [12, -7]], 4.6, ink);
}

function drawPlayer(p: TextPen, L: Layout, c: Palette, names: Names, tickers: Moving): void {
  const { K, head } = L;
  const name = namer(p, tickers);

  if (head?.icons) {
    p.at(head.left, head.y, K).line([[2, -8], [20, 10], [38, -8]], 5, WHITE);
    p.at(head.right, head.y, K);
    for (let i = 0; i < 3; i++) p.disc(-34 + i * 15, 0, 3.8, WHITE);
  }
  p.at(0, 0);
  if (head && names.album) {
    p.text(head.x, head.y - 16, 'PLAYING FROM ALBUM', 500, head.px[0], c.soft, head.center);
    name(names.album, head.x, head.y - 9 + head.px[1], 600, head.px[1], WHITE, head.width, head.center);
  }
  const [tx, ty, tpx, tw] = L.title;
  const [ax, ay, apx, aw] = L.artist;
  name(names.title, tx, ty, 700, tpx, WHITE, tw);
  name(names.artist, ax, ay, 400, apx, c.soft, aw);
  tick(p, L, c.light, c.ink);
  const { x0, x1, y, half } = L.prog;
  p.at(0, 0).rr(x0, y - half, x1, y + half, half, c.track);
  transport(p, L, c.ink);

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

/** Names and controls for all looks that sit on a picture instead of a plain gradient. */
function drawOver(p: TextPen, L: Layout, c: Colors, names: Names, tickers: Moving): void {
  const name = namer(p, tickers);
  if (L.album) name(names.album, ...lineOf(L.album), 500, L.album[2], c.faint, L.album[3], L.center);
  name(names.title, ...lineOf(L.title), 700, L.title[2], WHITE, L.title[3], L.center);
  name(names.artist, ...lineOf(L.artist), 400, L.artist[2], c.soft, L.artist[3], L.center);
  tick(p, L, c.light, c.ink);
  const { x0, x1, y, half } = L.prog;
  p.at(0, 0).rr(x0, y - half, x1, y + half, half, WHITE, 0.28);
  transport(p, L, c.ink);
}
const lineOf = (l: [number, number, number, number]): [number, number] => [l[0], l[1]];

/** The gallery wall: a title as large as two lines allow, with the album above and the artist below. */
function drawGallery(p: TextPen, L: Layout, c: Colors, names: Names, tickers: Moving): void {
  const name = namer(p, tickers);
  const [x, middle, most, width] = L.title;
  const { lines, px } = wrap(p.ctx, names.title, most, width);
  const step = Math.round(px * 1.08);
  let y = middle - (lines.length - 1) * Math.round(step / 2);
  name(names.album, L.album![0], y - Math.round(px * 1.12), 500, L.album![2], c.faint, L.album![3]);
  for (const line of lines) {
    name(line, x - 4, y, 700, px, WHITE, width + 4);
    y += step;
  }
  name(names.artist, L.artist[0], y - step + L.artist[1], 400, L.artist[2], c.faint, L.artist[3]);
  const { x0, x1, y: at, half } = L.prog;
  p.at(0, 0).rr(x0, at - half, x1, at + half, half, c.faint, 0.28);
}

/** Largest size at which a title fits in two lines, or three calmer ones. A word too long for a line is left to slide. */
function wrap(ctx: CanvasRenderingContext2D, text: string, most: number, width: number): { lines: string[]; px: number } {
  // East Asian text may break between any two letters
  const parts = text.match(/[\u3041-\u30ff\u3400-\u9fff\uff00-\uffef]|[^\s\u3041-\u30ff\u3400-\u9fff\uff00-\uffef]+|\s+/g) ?? [];
  const fit = (px: number) => {
    const lines = [''];
    for (const part of parts) {
      const longer = lines[lines.length - 1] + part;
      if (textWidth(ctx, longer.trim(), 700, px) <= width || !lines[lines.length - 1].trim()) lines[lines.length - 1] = longer;
      else lines.push(part);
    }
    return lines.map((l) => l.trim()).filter(Boolean);
  };
  for (const [from, to, count] of [[most, 70, 2], [84, 50, 3]]) {
    for (let px = from; px >= to; px -= 2) {
      const lines = fit(px);
      if (lines.length <= count && lines.every((l) => textWidth(ctx, l, 700, px) <= width)) return { lines, px };
    }
  }
  return { lines: text ? [text] : [], px: 84 };
}

interface Colors {
  soft: Rgb;
  faint: Rgb;
  light: Rgb;
  ink: Rgb;
}

// ---------------------------------------------------------------- phone mock-up

function drawScreen(p: TextPen, c: Palette, names: Names, tickers: Moving, full: boolean): void {
  const name = namer(p, tickers);
  if (full) p.rr(...PHONE.card, 26, WHITE, 0.12);
  else p.rr(...PHONE.card, 26, c.card);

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

  // header; with the cover up there the album goes above the title
  if (full) name(names.album, 212, 1084, 500, 23, c.soft, 590);
  else {
    p.line([[208, 304], [222.5, 318], [237, 304]], 4, WHITE);
    for (let i = 0; i < 3; i++) p.disc(845 + i * 13, 310, 3, WHITE);
  }
  if (!full && names.album) {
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

// ---------------------------------------------------------------- putting it together

/**
 * The page only draws letters and icons, because only the page has the fonts. Everything that touches
 * each pixel happens in one lasting worker, so the page never freezes and the memory is used again.
 */
let composer: Worker | null = null;
let sent: Cover | null = null; // the cover that worker has

async function compose(look: LookId, ui: ImageBitmap, cover: Cover): Promise<Composed> {
  composer ??= new Worker(new URL('./compose.worker.ts', import.meta.url), { type: 'module' });
  const worker = composer;
  const request: ComposeRequest = { look, ui, accent: cover.accent, cover: cover === sent ? null : await createImageBitmap(cover.image) };
  const reply = await new Promise<ComposeReply>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<ComposeReply>) => resolve(e.data);
    worker.onerror = (e) => reject(new Error(e.message || 'The drawing worker did not load.'));
    worker.postMessage(request, request.cover ? [ui, request.cover] : [ui]);
  }).catch((e: unknown) => {
    worker.terminate(); // the next build starts a new one
    composer = sent = null;
    throw e;
  });
  if (!reply.ok) {
    sent = null;
    throw new Error(reply.message);
  }
  sent = cover;
  return reply.made;
}

/** Builds a scene, one at a time. Fonts for these names must be loaded first (loadFonts). */
export async function buildScene(look: LookId, cover: Cover, names: Names, total: number): Promise<Scene> {
  let moving: Moving = []; // filled again by every band, always with the same names
  const slide = () => Promise.all(moving.map((make) => make()));
  const { h, s } = cover.accent;

  if (look === 'phone' || look === 'phoneFull' || look === 'phoneGlass') {
    const full = look === 'phoneFull';
    const c = phonePalette(cover.accent);
    const [x0, y0, x1, y1] = PHONE.screen;
    const ui = await smooth(x1 - x0, y1 - y0, (ctx) => {
      ctx.translate(-x0, -y0);
      drawScreen(new TextPen(ctx), c, names, (moving = []), full);
    });
    const made = await compose(look, ui, cover);
    const pitch = (PHONE.viz[2] - PHONE.viz[0]) / 42;
    return {
      ...made,
      W: PHONE.W, H: PHONE.H, total, tickers: await slide(),
      prog: { x0: 212, x1: 869, y: 1246, half: 4, knob: 10, time: { y: 1281, left: [212, false], right: [869, true] }, length: false },
      digits: await label({ px: 20 }, c.soft),
      viz: { kind: 'bars', box: PHONE.viz, count: 42, radius: pitch * 0.29, top: css(c.light), bottom: css(c.accent.map((v) => Math.min(255, v * 1.12)) as Rgb) },
    };
  }

  const L: Layout = LAYOUTS[look];
  const { W, H, K, kind, prog } = L;
  const c = playerPalette(cover.accent);
  const over: Colors = { soft: hsv(h, s * 0.18, 0.88), faint: hsv(h, s * 0.25, kind === 'glass' ? 0.72 : 0.78), light: c.light, ink: c.ink };
  const ui = await smooth(W, H, (ctx) => {
    const pen = new TextPen(ctx);
    moving = [];
    if (kind === 'player') drawPlayer(pen, L, c, names, moving);
    else if (kind === 'gallery') drawGallery(pen, L, over, names, moving);
    else drawOver(pen, L, over, names, moving);
  });
  const made = await compose(look, ui, cover);
  const below = prog.y + Math.round(kind === 'gallery' ? 21 : 17 * K) + prog.px;
  return {
    ...made,
    W, H, total, tickers: await slide(),
    prog: {
      x0: prog.x0, x1: prog.x1, y: prog.y, half: prog.half, knob: prog.knob,
      time: prog.beside
        ? { y: prog.y + Math.round(prog.px * 0.36), left: [prog.x0 - 30, true], right: [prog.x1 + 30, false] }
        : { y: below, left: [prog.x0, false], right: [prog.x1, true] },
      length: kind === 'glass' || kind === 'gallery',
    },
    digits: await label(prog, kind === 'player' ? c.soft : kind === 'gallery' ? over.faint : over.soft),
    viz: spectrum(L, made.vinyl, c, cover.accent),
  };
}

function spectrum({ kind, viz }: Layout, vinyl: Vinyl | undefined, c: Palette, { h, s }: Accent): Spectrum | null {
  if (vinyl) return { kind: 'ring', box: [vinyl.edge, 0, 1080, 0], count: 48, radius: 3.2, top: css(c.light), bottom: css(hsv(h, s * 0.9, 1)) };
  if (!viz) return null; // the ribs of the glass are the spectrum
  if (kind === 'gallery') return { kind: 'line', box: viz, count: 48, radius: 1.5, top: css(hsv(h, s * 0.28, 1)), bottom: css(hsv(h, s, 1), 0.1) };
  const pitch = (viz[2] - viz[0]) / 48;
  if (kind === 'full') return { kind: 'bars', box: viz, count: 48, radius: pitch * 0.32, top: css(hsv(h, s * 0.2, 1), 0.85), bottom: css(hsv(h, s * 0.75, 1), 0.34) };
  return { kind: 'bars', box: viz, count: 48, radius: pitch * 0.3, top: css(c.light), bottom: css(c.accent) };
}

export function closeScene(s: Scene): void {
  for (const b of bitmaps(s)) b.close();
}
