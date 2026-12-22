import { GLYPH_PAD, GLYPHS, PHASES, type Scene, type TickerArt } from './scene';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const SPEED = 120; // px/s
const PAUSE = 2.5; // s
const EASE = 0.5; // s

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

/** The backdrop shows only outside these edges; the phone itself is solid between y 246 and 1670. */
const AROUND_PHONE: [number, number, number, number][] = [[0, 0, 1080, 246], [0, 1670, 1080, 250], [0, 246, 136, 1424], [946, 246, 134, 1424]];

const scratch = (w: number, h: number): OffscreenCanvasRenderingContext2D => new OffscreenCanvas(w, h).getContext('2d')!;

/**
 * Draws frames of a scene. Used by both the live preview and the export, on the page and in a worker.
 * After the first frame only the moving parts are redrawn; the phone mock-up redraws everything.
 */
export class Painter {
  /** Areas the last paint() has changed: x, y, width, height. */
  readonly changed: [number, number, number, number][] = [];
  private fresh = true;
  private strips: { art: TickerArt; ctx: OffscreenCanvasRenderingContext2D }[];
  private small: OffscreenCanvasRenderingContext2D | null;
  private bars: CanvasGradient;
  private grain: CanvasPattern | null;

  constructor(private ctx: Ctx, readonly scene: Scene) {
    this.strips = scene.tickers.map((art) => ({ art, ctx: scratch(art.w, art.h) }));
    this.small = scene.phone ? scratch(scene.W / 4, scene.H / 4) : null;
    this.grain = scene.phone ? ctx.createPattern(scene.phone.noise, 'repeat') : null;
    this.bars = ctx.createLinearGradient(0, scene.viz.box[1], 0, scene.viz.box[3]);
    this.bars.addColorStop(0, scene.viz.top);
    this.bars.addColorStop(1, scene.viz.bottom);
  }

  /** t = position in the song (s), levels = bar heights 0..1, bass 0..1. */
  paint(t: number, levels: Float32Array, bass: number): void {
    const { ctx, scene } = this;
    this.changed.length = 0;
    if (this.fresh) this.changed.push([0, 0, scene.W, scene.H]);
    else if (scene.phone) this.changed.push(...AROUND_PHONE);
    if (scene.phone) this.backdrop(t, bass);
    else if (this.fresh) ctx.drawImage(scene.still, 0, 0);
    for (const s of this.strips) this.ticker(s.art, s.ctx, t);
    this.progress(t);
    this.spectrum(levels);
    this.fresh = false;
  }

  private restore(x: number, y: number, w: number, h: number): void {
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(this.scene.W - x, Math.ceil(w) + 1);
    h = Math.min(this.scene.H - y, Math.ceil(h) + 1);
    if (!this.scene.phone) this.ctx.drawImage(this.scene.still, x, y, w, h, x, y, w, h); // the mock-up is already redrawn
    if (!this.fresh) this.changed.push([x, y, w, h]);
  }

  private backdrop(t: number, bass: number): void {
    const { ctx, scene } = this;
    const { W, H } = scene;
    const p = scene.phone!;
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
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = this.grain!;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(scene.still, 0, 0);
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
    const { x0, x1, y, half, knob, timeY } = scene.prog;
    const { tile, base } = scene.digits;
    const pad = Math.ceil(knob) + 2;
    this.restore(x0 - pad, y - pad, x1 - x0 + pad * 2, pad * 2);
    this.restore(x0 - pad, timeY - base, x1 - x0 + pad * 2, tile[1]);
    const x = x0 + (x1 - x0) * Math.min(1, Math.max(0, t / scene.total));
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.roundRect(x0, y - half, Math.max(half * 2, x - x0), half * 2, half);
    ctx.arc(x, y, knob, 0, Math.PI * 2);
    ctx.fill('nonzero');
    const end = Math.trunc(scene.total);
    const sec = Math.min(Math.trunc(t + 1e-6), end);
    const clock = (s: number) => `${Math.trunc(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    this.label(clock(sec), x0, timeY, false);
    this.label(`-${clock(end - sec)}`, x1, timeY, true);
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

  private spectrum(levels: Float32Array): void {
    const { ctx, scene } = this;
    const { box: [x0, y0, x1, y1], gap, count, radius: r } = scene.viz;
    const pitch = (x1 - x0 - (gap ? gap[1] - gap[0] : 0)) / count;
    if (gap) {
      this.restore(x0, y0, gap[0] - x0, y1 - y0);
      this.restore(gap[1], y0, x1 - gap[1], y1 - y0);
    } else this.restore(x0, y0, x1 - x0, y1 - y0);
    ctx.fillStyle = this.bars;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const cx = x0 + (i + 0.5) * pitch + (gap && i >= count / 2 ? gap[1] - gap[0] : 0);
      const h = 2 * r + levels[i] * (y1 - y0 - 2 * r);
      ctx.roundRect(cx - r, y1 - h, r * 2, h, r);
    }
    ctx.fill();
  }
}
