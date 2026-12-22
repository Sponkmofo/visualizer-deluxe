import { css, type Rgb } from './color';
import { putText, textWidth, type Weight } from './text';

type Point = [number, number];

/** Vector drawing in final-frame pixels, around a movable, scalable origin. */
export class Pen {
  private ox = 0;
  private oy = 0;
  private k = 1;

  constructor(readonly ctx: CanvasRenderingContext2D) {
    ctx.lineCap = ctx.lineJoin = 'round';
  }

  at(x: number, y: number, k = 1): this {
    [this.ox, this.oy, this.k] = [x, y, k];
    return this;
  }

  private x = (v: number) => this.ox + v * this.k;
  private y = (v: number) => this.oy + v * this.k;

  rr(x0: number, y0: number, x1: number, y1: number, r: number, fill: Rgb, a = 1): void {
    const { ctx } = this;
    ctx.fillStyle = css(fill, a);
    ctx.beginPath();
    ctx.roundRect(this.x(x0), this.y(y0), (x1 - x0) * this.k, (y1 - y0) * this.k, r * this.k);
    ctx.fill();
  }

  disc(x: number, y: number, r: number, fill: Rgb): void {
    const { ctx } = this;
    ctx.fillStyle = css(fill);
    ctx.beginPath();
    ctx.arc(this.x(x), this.y(y), r * this.k, 0, Math.PI * 2);
    ctx.fill();
  }

  private path(pts: Point[]): void {
    this.ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? this.ctx.lineTo(this.x(x), this.y(y)) : this.ctx.moveTo(this.x(x), this.y(y))));
  }

  line(pts: Point[], w: number, stroke: Rgb): void {
    this.path(pts);
    this.ctx.strokeStyle = css(stroke);
    this.ctx.lineWidth = w * this.k;
    this.ctx.stroke();
  }

  /** Filled polygon with corners rounded by r. */
  poly(pts: Point[], r: number, fill: Rgb): void {
    this.path(pts);
    this.ctx.closePath();
    this.ctx.fillStyle = this.ctx.strokeStyle = css(fill);
    this.ctx.lineWidth = r * 2 * this.k;
    this.ctx.fill();
    this.ctx.stroke();
  }

  arc(x: number, y: number, r: number, from: number, to: number, w: number, stroke: Rgb): void {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(this.x(x), this.y(y), r * this.k, (from * Math.PI) / 180, (to * Math.PI) / 180);
    ctx.strokeStyle = css(stroke);
    ctx.lineWidth = w * this.k;
    ctx.lineCap = 'butt';
    ctx.stroke();
    ctx.lineCap = 'round';
  }

  text(x: number, y: number, text: string, weight: Weight, px: number, fill: Rgb, centered = false): void {
    this.ctx.fillStyle = css(fill);
    putText(this.ctx, text, centered ? x - textWidth(this.ctx, text, weight, px) / 2 : x, y, weight, px);
  }
}

/** Points of a quarter circle. */
export function bend(cx: number, cy: number, from: number, to: number, r: number): Point[] {
  return Array.from({ length: 14 }, (_, i) => {
    const a = ((from + ((to - from) * i) / 13) * Math.PI) / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}
