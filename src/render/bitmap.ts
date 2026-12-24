/** A canvas whose pixels are read back, on the page or in a worker. */
export function sheet(w: number, h: number): OffscreenCanvasRenderingContext2D {
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('This device has run out of memory for drawing.');
  return ctx;
}

/** Gives a picture's memory back at once instead of whenever the browser gets round to it. */
export function discard(img: ImageData): void {
  const buffer = img.data.buffer as ArrayBuffer & { transfer?(size: number): ArrayBuffer };
  buffer.transfer?.(0);
}

/** Repeated halving keeps large covers clean in browsers with simple scaling. */
export function shrink(src: CanvasImageSource, sx: number, sy: number, side: number, to: number): OffscreenCanvas {
  let size = side;
  let cur: CanvasImageSource = src;
  let [x, y] = [sx, sy];
  for (;;) {
    const next = Math.max(to, Math.ceil(size / 2));
    const c = sheet(next, next);
    c.imageSmoothingQuality = 'high';
    c.drawImage(cur, x, y, size, size, 0, 0, next, next);
    if (cur !== src) (cur as OffscreenCanvas).width = 0;
    if (next === to) return c.canvas;
    [cur, x, y, size] = [c.canvas, 0, 0, next];
  }
}

/** Every bitmap inside a scene or a part of one, however deep. */
export function bitmaps(from: unknown): ImageBitmap[] {
  if (from instanceof ImageBitmap) return [from];
  if (typeof from !== 'object' || from === null) return [];
  return Object.values(from).flatMap(bitmaps);
}
