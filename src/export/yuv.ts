export type Rect = [x: number, y: number, w: number, h: number];

/**
 * A 4:2:0 picture in limited-range BT.709, kept in step with a canvas. Handing the encoder this
 * instead of the canvas fixes the colours: browsers otherwise pick full range, which some apps show wrongly.
 * Only the areas that changed are converted.
 */
export class YuvPicture {
  private data: Uint8Array<ArrayBuffer>;

  constructor(private W: number, private H: number) {
    this.data = new Uint8Array((W * H * 3) / 2);
  }

  update(ctx: OffscreenCanvasRenderingContext2D, rects: Rect[]): void {
    for (const [x, y, w, h] of rects) {
      // colour is stored per 2x2 pixels, so work on even edges
      const x0 = Math.max(0, Math.floor(x / 2) * 2);
      const y0 = Math.max(0, Math.floor(y / 2) * 2);
      const x1 = Math.min(this.W, Math.ceil((x + w) / 2) * 2);
      const y1 = Math.min(this.H, Math.ceil((y + h) / 2) * 2);
      if (x1 > x0 && y1 > y0) this.convert(ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data, x0, y0, x1 - x0, y1 - y0);
    }
  }

  private convert(px: Uint8ClampedArray, x0: number, y0: number, w: number, h: number): void {
    const { W, H, data } = this;
    const u0 = W * H;
    const v0 = u0 + u0 / 4;
    const row = w * 4;
    // 16-bit fixed point; the last term of each line is the offset plus half for rounding
    for (let y = 0; y < h; y += 2) {
      let a = y * row;
      let b = a + row;
      let l = (y0 + y) * W + x0;
      let c = ((y0 + y) >> 1) * (W >> 1) + (x0 >> 1);
      for (let x = 0; x < w; x += 2, a += 8, b += 8, l += 2, c++) {
        const r1 = px[a], g1 = px[a + 1], b1 = px[a + 2];
        const r2 = px[a + 4], g2 = px[a + 5], b2 = px[a + 6];
        const r3 = px[b], g3 = px[b + 1], b3 = px[b + 2];
        const r4 = px[b + 4], g4 = px[b + 5], b4 = px[b + 6];
        data[l] = (11966 * r1 + 40254 * g1 + 4064 * b1 + 1081344) >> 16;
        data[l + 1] = (11966 * r2 + 40254 * g2 + 4064 * b2 + 1081344) >> 16;
        data[l + W] = (11966 * r3 + 40254 * g3 + 4064 * b3 + 1081344) >> 16;
        data[l + W + 1] = (11966 * r4 + 40254 * g4 + 4064 * b4 + 1081344) >> 16;
        const r = r1 + r2 + r3 + r4;
        const g = g1 + g2 + g3 + g4;
        const bl = b1 + b2 + b3 + b4;
        data[u0 + c] = (-1649 * r - 5547 * g + 7196 * bl + 8421376) >> 16;
        data[v0 + c] = (7196 * r - 6536 * g - 660 * bl + 8421376) >> 16;
      }
    }
  }

  frame(timestamp: number, duration: number): VideoFrame {
    return new VideoFrame(this.data, {
      format: 'I420',
      codedWidth: this.W,
      codedHeight: this.H,
      timestamp: Math.round(timestamp * 1e6),
      duration: Math.round(duration * 1e6),
      colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: false },
    });
  }
}
