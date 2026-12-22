export type Rgb = [number, number, number];
export interface Accent {
  h: number;
  s: number;
}

/** HSV (0..1) to RGB (0..255). */
export function hsv(h: number, s: number, v: number): Rgb {
  s = Math.min(1, s);
  const f = (n: number) => {
    const k = (n + h * 6) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [f(5), f(3), f(1)];
}

function toHsv(r: number, g: number, b: number): Rgb {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, max ? d / max : 0, max / 255];
}

export const css = (c: Rgb, a = 1): string => `rgb(${c.map(Math.trunc).join(' ')} / ${a})`;

/** Small fixed-seed generator, so the same cover always gives the same colours. */
export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const K = 7;

/** Most prominent saturated colour of the cover; black-and-white art gives a grey look by itself. `px` is 96x96 RGBA. */
export function accentFrom(px: Uint8ClampedArray): Accent {
  const n = px.length / 4;
  const rnd = random(1);
  const dist = (i: number, c: Rgb) => (px[i * 4] - c[0]) ** 2 + (px[i * 4 + 1] - c[1]) ** 2 + (px[i * 4 + 2] - c[2]) ** 2;
  const at = (i: number): Rgb => [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
  let best = { cost: Infinity, centers: [] as Rgb[], share: [] as number[] };

  for (let attempt = 0; attempt < 6; attempt++) {
    const near = new Float64Array(n).fill(Infinity);
    let centers: Rgb[] = [at(Math.floor(rnd() * n))];
    while (centers.length < K) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += near[i] = Math.min(near[i], dist(i, centers[centers.length - 1]));
      let pick = rnd() * sum;
      let i = 0;
      while (i < n - 1 && (pick -= near[i]) > 0) i++;
      centers.push(at(i));
    }
    let cost = 0;
    let count: number[] = [];
    for (let round = 0; round < 40; round++) {
      const sum = centers.map(() => [0, 0, 0]);
      count = centers.map(() => 0);
      cost = 0;
      for (let i = 0; i < n; i++) {
        let k = 0;
        let d = Infinity;
        for (let c = 0; c < K; c++) {
          const e = dist(i, centers[c]);
          if (e < d) [d, k] = [e, c];
        }
        cost += d;
        count[k]++;
        for (let c = 0; c < 3; c++) sum[k][c] += px[i * 4 + c];
      }
      let moved = 0;
      centers = centers.map((c, k) => {
        if (!count[k]) return c;
        const m = sum[k].map((v) => v / count[k]) as Rgb;
        moved = Math.max(moved, Math.hypot(m[0] - c[0], m[1] - c[1], m[2] - c[2]));
        return m;
      });
      if (moved < 0.5) break;
    }
    if (cost < best.cost) best = { cost, centers, share: count.map((c) => c / n) };
  }

  let top = -1;
  let win: Accent = { h: 0, s: 0 };
  best.centers.forEach((c, k) => {
    const [h, s, v] = toHsv(...c);
    const score = Math.sqrt(best.share[k]) * s * (0.15 + v);
    if (score > top) [top, win] = [score, { h, s }];
  });
  return win;
}

export interface Palette {
  gradient: [Rgb, Rgb, Rgb];
  soft: Rgb;
  ink: Rgb;
  track: Rgb;
  light: Rgb;
  accent: Rgb;
  card: Rgb;
}

export function playerPalette({ h, s }: Accent): Palette {
  return {
    gradient: [hsv(h, s * 0.92, 0.56), hsv(h, s * 0.95, 0.35), hsv(h, s * 0.85, 0.15)],
    soft: hsv(h, s * 0.22, 0.82),
    ink: hsv(h, s * 0.9, 0.2),
    track: hsv(h, s * 0.45, 0.47),
    light: hsv(h, s * 0.34, 1),
    accent: hsv(h, s * 0.95, 0.88),
    card: hsv(h, s * 0.9, 0.36),
  };
}

export function phonePalette({ h, s }: Accent): Palette {
  return {
    ...playerPalette({ h, s }),
    gradient: [hsv(h, s * 0.92, 0.56), hsv(h, s * 0.95, 0.33), hsv(h, s * 0.85, 0.13)],
    soft: hsv(h, s * 0.22, 0.8),
    accent: hsv(h, s * 0.95, 0.78),
    card: hsv(h, s * 0.9, 0.42),
  };
}
