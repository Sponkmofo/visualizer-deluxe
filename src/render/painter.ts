import type { Back, Vinyl } from './compose.worker';
import { GLYPH_PAD, GLYPHS, PHASES, type Scene, type Spectrum, type TickerArt } from './scene';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const SPEED = 120; // px/s
const PAUSE = 2.5; // s
const EASE = 0.5; // s
const GAP = 9; // px between a record's rim and its bars
const REACH = 76; // px for the longest of them
const SPIN = 1.2; // the record's turn, in radians per second

/** How far a long name has slid at time t: rest, ease in, steady, ease out, repeat. Whole pixels keep letters crisp. */
export function tickerOffset(loop: number, time: number): number {
  const run = loop / SPEED + EASE;
  const t = (time % (PAUSE + run)) - PAUSE;
  if (t <= 0) return 0;
  let d: number;
  if (t < EASE) d = (SPEED * t * t) / (2 * EASE);
  else if (t > run - EASE) d = loop - (SPEED * (run - t) ** 2) / (2 * EASE);
  else d = SPEED * (t - EASE / 2);
  return Math.min(Math.round(d), loop);
}

const scratch = (w: number, h: number): OffscreenCanvasRenderingContext2D => new OffscreenCanvas(w, h).getContext('2d')!;

/**
 * Draws frames of a scene. Used by both the live preview and the export, on the page and in a worker.
 * After the first frame only the moving parts are redrawn; looks with a moving background redraw everything.
 */
export class Painter {
  /** Areas the last paint() has changed: x, y, width, height. */
  readonly changed: [number, number, number, number][] = [];
  private fresh = true;
  private strips: { art: TickerArt; ctx: OffscreenCanvasRenderingContext2D }[];
  private small: OffscreenCanvasRenderingContext2D | null;
  private bars: CanvasGradient | null = null;

  constructor(private ctx: Ctx, readonly scene: Scene) {
    const { back, viz } = scene;
    this.strips = scene.tickers.map((art) => ({ art, ctx: scratch(art.w, art.h) }));
    this.small = back?.kind === 'drift' ? scratch(scene.W / 4, scene.H / 4) : null;
    if (viz?.kind === 'bars') {
      this.bars = ctx.createLinearGradient(0, viz.box[1], 0, viz.box[3]);
      this.bars.addColorStop(0, viz.top);
      this.bars.addColorStop(1, viz.bottom);
    } else if (viz?.kind === 'ring' && scene.vinyl) {
      const { x, y, r } = scene.vinyl;
      this.bars = ctx.createRadialGradient(x, y, r + GAP, x, y, r + GAP + REACH);
      this.bars.addColorStop(0, viz.bottom);
      this.bars.addColorStop(1, viz.top);
    }
  }

  /** t = position in the song (s), levels = bar heights 0..1, bass and energy 0..1. */
  paint(t: number, levels: Float32Array, bass: number, energy: number): void {
    const { ctx, scene } = this;
    const { back } = scene;
    this.changed.length = 0;
    if (this.fresh) this.changed.push([0, 0, scene.W, scene.H]);
    else if (back) this.changed.push(...back.live);
    if (back) {
      if (back.kind === 'drift') this.drift(back, t, bass);
      else if (back.kind === 'glass') this.glass(back, t, levels, energy);
      else this.lamp(back, bass, energy);
      ctx.globalCompositeOperation = 'lighter';
      // one by one: a repeating pattern does the same, but takes the browser about ten times as long
      const n = back.noise.width;
      for (let y = 0; y < scene.H; y += n) for (let x = 0; x < scene.W; x += n) ctx.drawImage(back.noise, x, y);
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(scene.still, 0, 0);
    } else if (this.fresh) ctx.drawImage(scene.still, 0, 0);
    if (scene.vinyl) this.vinyl(scene.vinyl, t, levels, bass);
    for (const s of this.strips) this.ticker(s.art, s.ctx, t);
    this.progress(t);
    if (scene.viz?.kind === 'bars') this.spectrum(scene.viz, levels);
    else if (scene.viz?.kind === 'line') this.line(scene.viz, levels);
    this.fresh = false;
  }

  private restore(x: number, y: number, w: number, h: number): void {
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(this.scene.W - x, Math.ceil(w) + 1);
    h = Math.min(this.scene.H - y, Math.ceil(h) + 1);
    const { back, still } = this.scene;
    if (!back) this.ctx.drawImage(still, x, y, w, h, x, y, w, h); // otherwise already redrawn
    if (this.fresh || back?.live.some(([a, b, c, d]) => x >= a && y >= b && x + w <= a + c && y + h <= b + d)) return;
    this.changed.push([x, y, w, h]);
  }

  private drift(p: Extract<Back, { kind: 'drift' }>, t: number, bass: number): void {
    const { ctx, scene } = this;
    const { W, H } = scene;
    const s = this.small!; // it is blurred anyway: build it small, then enlarge
    const zoom = (4.6 * (1 + 0.05 * bass) * 2) / 4; // the backdrop bitmap is half size
    s.setTransform(1, 0, 0, 1, W / 8, H / 8);
    s.rotate(Math.sin(t * 0.23) * 0.35);
    s.scale(zoom, zoom);
    s.translate(-(150 + 17 * Math.sin(t * 0.31)), -(150 + 20 * Math.cos(t * 0.27)));
    s.drawImage(p.backdrop, 0, 0);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(s.canvas, 0, 0, W, H);
    if (bass > 0) {
      ctx.globalAlpha = 0.95 * bass;
      ctx.drawImage(p.halo, 0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }

  /** Every rib is a lens over its own strip of the cover and follows its own frequency: low in the middle, high at the sides. */
  private glass(g: Extract<Back, { kind: 'glass' }>, t: number, levels: Float32Array, energy: number): void {
    const { ctx, scene } = this;
    const { W, H } = scene;
    const { rib, pad } = g;
    const n = W / rib;
    const k = g.side / Math.max(W, H); // bitmap pixels per frame pixel
    const left = (Math.max(W, H) - W) / 2;
    const drift = left + 26 * Math.sin(t * 0.35);
    const top = Math.max(0, W - H) * 0.3 + 14 * Math.cos(t * 0.27);
    const level = Array.from({ length: n }, (_, i) => {
      const at = (Math.abs(i + 0.5 - n / 2) / (n / 2)) * (levels.length - 1);
      const lo = Math.floor(at);
      return levels[lo] + ((levels[lo + 1] ?? levels[lo]) - levels[lo]) * (at - lo);
    });
    ctx.imageSmoothingQuality = 'low';
    level.forEach((lv, i) => {
      const mid = (i + 0.5) * rib;
      const half = (rib / 2) * (1.5 + 2.6 * lv);
      const x = mid + 0.1 * (mid - W / 2) + drift - half;
      const zoom = 1 - 0.13 * lv;
      const y = (H / 2) * (1 - zoom) + top - 46 * lv;
      ctx.drawImage(g.src, pad + x * k, pad + y * k, half * 2 * k, H * zoom * k, i * rib, 0, rib, H);
    });
    ctx.fillStyle = `rgb(0 0 0 / ${0.38 - 0.3 * Math.min(1, energy)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    level.forEach((lv, i) => {
      const from = Math.round(Math.max(0, 0.9 - 0.86 * lv) * H); // where the light behind this rib begins
      const full = Math.round(from + 0.55 * H); // whole pixels, or a seam would show between the two parts
      ctx.globalAlpha = 0.32 + 0.52 * lv;
      ctx.drawImage(g.ramp, 0, 0, 1, Math.min(256, ((H - from) / (full - from)) * 256), i * rib, from, rib, Math.min(H, full) - from);
      if (full < H) ctx.drawImage(g.ramp, 0, 255, 1, 1, i * rib, full, rib, H - full);
    });
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(g.shade, 0, 0, W, 1, 0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    level.forEach((lv, i) => {
      ctx.globalAlpha = (7 + 60 * lv ** 1.5) / 255;
      ctx.drawImage(g.glint, 0, 0, rib, 1, i * rib, 0, rib, H);
    });
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** The wall behind the framed cover gets brighter with the music. */
  private lamp(l: Extract<Back, { kind: 'lamp' }>, bass: number, energy: number): void {
    const { ctx, scene } = this;
    ctx.drawImage(l.wall, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingQuality = 'high';
    for (let light = 0.16 + energy + 0.42 * bass; light > 0; light -= 1) {
      ctx.globalAlpha = Math.min(1, light);
      ctx.drawImage(l.glow, 0, 0, scene.W, scene.H);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /** The record turns beside its sleeve while the spectrum stands on its rim: low notes to the right, high ones up and down. */
  private vinyl(v: Vinyl, t: number, levels: Float32Array, bass: number): void {
    const { ctx, scene } = this;
    const { x, y, r, hole, edge } = v;
    const bottom = y + r + GAP + REACH;
    this.restore(edge, 0, scene.W - edge, bottom);
    ctx.save();
    ctx.beginPath();
    ctx.rect(edge, 0, scene.W - edge, bottom);
    ctx.clip();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.12 + 0.88 * bass;
    ctx.imageSmoothingQuality = 'high';
    const wide = v.halo.width * 4;
    ctx.drawImage(v.halo, x - wide / 2, y - wide / 2, wide, wide);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // bars all along the part of the rim that shows
    const { radius: half } = scene.viz!;
    const open = Math.acos((edge - x) / (r + GAP + REACH)) - 0.01;
    ctx.fillStyle = this.bars!;
    ctx.beginPath();
    for (let i = 0; i < levels.length; i++) {
      for (const side of [-1, 1]) {
        const a = side * ((i + 0.5) / levels.length) * open;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const [r0, r1] = [r + GAP + half, r + GAP + half + levels[i] * (REACH - half * 2)];
        const turn = a + Math.PI / 2;
        // a round-ended bar pointing outwards
        ctx.moveTo(x + c * r0 + half * Math.cos(turn), y + s * r0 + half * Math.sin(turn));
        ctx.arc(x + c * r0, y + s * r0, half, turn, turn + Math.PI);
        ctx.arc(x + c * r1, y + s * r1, half, turn + Math.PI, turn + Math.PI * 2);
        ctx.closePath();
      }
    }
    ctx.fill();

    ctx.drawImage(v.disc, x - v.disc.width / 2, y - v.disc.height / 2);
    ctx.translate(x, y);
    ctx.rotate((t * SPIN) % (Math.PI * 2));
    ctx.drawImage(v.label, -hole, -hole);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // the sleeve's shadow falls on the record
    const shade = ctx.createLinearGradient(edge, 0, edge + 46, 0);
    shade.addColorStop(0, 'rgb(0 0 0 / 0.62)');
    shade.addColorStop(0.35, 'rgb(0 0 0 / 0.24)');
    shade.addColorStop(1, 'rgb(0 0 0 / 0)');
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private ticker(a: TickerArt, s: OffscreenCanvasRenderingContext2D, t: number): void {
    const off = tickerOffset(a.loop, t);
    s.globalCompositeOperation = 'copy';
    s.drawImage(a.strip, off, 0, a.w, a.h, 0, 0, a.w, a.h);
    s.globalCompositeOperation = 'destination-out';
    const fade = (x0: number, x1: number, alpha: number) => {
      const g = s.createLinearGradient(x0, 0, x1, 0);
      g.addColorStop(0, 'rgb(0 0 0 / 0)');
      g.addColorStop(1, `rgb(0 0 0 / ${alpha})`);
      s.fillStyle = g;
      s.fillRect(Math.min(x0, x1), 0, a.fade, a.h);
    };
    fade(a.w - a.fade, a.w, 1);
    const near = Math.min(1, Math.min(off, a.loop - off) / a.fade); // no left fade while resting
    if (near > 0) fade(a.fade, 0, near);
    this.restore(a.x, a.y, a.w, a.h);
    this.ctx.drawImage(s.canvas, a.x, a.y);
  }

  private progress(t: number): void {
    const { ctx, scene } = this;
    const { x0, x1, y, half, knob, time, length } = scene.prog;
    const { tile, base } = scene.digits;
    const pad = Math.ceil(Math.max(knob, half)) + 2;
    this.restore(x0 - pad, y - pad, x1 - x0 + pad * 2, pad * 2);
    const end = Math.trunc(scene.total);
    const sec = Math.min(Math.trunc(t + 1e-6), end);
    const clock = (s: number) => `${Math.trunc(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const words = [clock(sec), length ? clock(end) : `-${clock(end - sec)}`];
    const sides = [time.left, time.right];
    words.forEach((word, i) => {
      const [at, right] = sides[i];
      const w = tile[0] * (word.length + 2); // room for a digit more, which may have been there a frame ago
      this.restore(right ? at - w : at - GLYPH_PAD, time.y - base, w + GLYPH_PAD, tile[1]);
    });
    const x = x0 + (x1 - x0) * Math.min(1, Math.max(0, t / scene.total));
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.roundRect(x0, y - half, Math.max(half * 2, x - x0), half * 2, half);
    if (knob) ctx.arc(x, y, knob, 0, Math.PI * 2);
    ctx.fill('nonzero');
    words.forEach((word, i) => this.label(word, sides[i][0], time.y, sides[i][1]));
  }

  /** Digits sit in equal cells, so the time never jitters. */
  private label(text: string, x: number, y: number, right: boolean): void {
    const { sheet, tile, base, widths } = this.scene.digits;
    if (right) for (const c of text) x -= widths[c];
    for (const c of text) {
      const q = Math.round(x * PHASES);
      const phase = ((q % PHASES) + PHASES) % PHASES;
      const left = (q - phase) / PHASES;
      this.ctx.drawImage(sheet, GLYPHS.indexOf(c) * tile[0], phase * tile[1], tile[0], tile[1], left - GLYPH_PAD, y - base, tile[0], tile[1]);
      x += widths[c];
    }
  }

  private spectrum({ box: [x0, y0, x1, y1], count, radius: r }: Spectrum, levels: Float32Array): void {
    const { ctx } = this;
    const pitch = (x1 - x0) / count;
    const foot = y1 >= this.scene.H ? y1 + r : y1; // bars that stand on the frame's edge have no round foot
    this.restore(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = this.bars!;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const cx = x0 + (i + 0.5) * pitch;
      const h = 2 * r + levels[i] * (foot - y0 - 2 * r);
      ctx.roundRect(cx - r, foot - h, r * 2, h, r);
    }
    ctx.fill();
  }

  /** One thin glowing line that settles to flat at both ends. */
  private line({ box: [x0, y0, x1, y1], count, radius, top, bottom }: Spectrum, levels: Float32Array): void {
    const { ctx } = this;
    const step = 4;
    const n = (x1 - x0) / step + 1;
    const raw = Float32Array.from({ length: n }, (_, i) => {
      const at = (i / (n - 1)) * (count - 1);
      const lo = Math.floor(at);
      return levels[lo] + ((levels[lo + 1] ?? levels[lo]) - levels[lo]) * (at - lo);
    });
    const R = 5; // smooths over 43 pixels
    ctx.beginPath();
    for (let i = R; i < n - R; i++) {
      let v = 0;
      let sum = 0;
      for (let k = -R; k <= R; k++) {
        const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / (R + 0.4));
        v += raw[i + k] * w;
        sum += w;
      }
      const near = Math.min(1, Math.max(0, (Math.min(i, n - 1 - i) * step - 20) / 130));
      const e = near * near * (3 - 2 * near);
      ctx.lineTo(x0 + i * step, y1 - 30 - (v / sum) * e * (y1 - y0 - 45));
    }
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = bottom;
    for (const w of [34, 26, 19, 13, 8]) {
      ctx.lineWidth = w;
      ctx.stroke();
    }
    ctx.strokeStyle = top;
    ctx.lineWidth = radius * 2;
    ctx.stroke();
  }
}
