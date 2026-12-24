/** Silence trimming and spectrum analysis. Ported from the Python prototype; keep the numbers in step with DESIGN.md 5.2 and 5.3. */

export const SR = 44100;

const BLOCK = SR / 100;
const HEAD_DB = -60;
const TAIL_DB = -50;
const HEAD_KEEP = 0.05;
const TAIL_KEEP = 0.5;

/** Interleaved stereo, 16 bit, 44.1 kHz. */
export interface Pcm {
  data: Int16Array<ArrayBuffer>;
  frames: number;
}

export interface Analysis {
  fps: number;
  frames: number;
  /** frames x 48, for the player layouts. */
  bars48: Float32Array<ArrayBuffer>;
  /** frames x 42, for the phone mock-up. */
  bars42: Float32Array<ArrayBuffer>;
  /** One value per frame, for the phone mock-up's glow and backdrop. */
  bass: Float32Array<ArrayBuffer>;
  /** How full the sound is, following slowly: one value per frame, for light that swells with the music. */
  energy: Float32Array<ArrayBuffer>;
}

/** First and one-past-last frame to keep. Silence inside the song is never touched. */
export function trimPoints(pcm: Pcm): [number, number] {
  const blocks = Math.ceil(pcm.frames / BLOCK);
  const headLevel = 32768 * 10 ** (HEAD_DB / 20);
  const tailLevel = 32768 * 10 ** (TAIL_DB / 20);
  const peak = (b: number): number => {
    let top = 0;
    const end = Math.min(pcm.frames, (b + 1) * BLOCK) * 2;
    for (let i = b * BLOCK * 2; i < end; i++) {
      const v = Math.abs(pcm.data[i]);
      if (v > top) top = v;
    }
    return top;
  };
  let last = blocks - 1;
  while (last >= 0 && peak(last) <= tailLevel) last--;
  if (last < 0) return [0, pcm.frames]; // silent or extremely quiet file: leave it alone
  let first = 0;
  while (peak(first) <= headLevel) first++;
  return [
    Math.max(0, Math.trunc(first * BLOCK - HEAD_KEEP * SR)),
    Math.min(pcm.frames, Math.trunc((last + 1) * BLOCK + TAIL_KEEP * SR)),
  ];
}

/** Cuts the silence at both ends and fades the cut edges, so they cannot click. */
export function trimSilence(pcm: Pcm): Pcm {
  const [a, b] = trimPoints(pcm);
  if (a === 0 && b === pcm.frames) return pcm;
  const data = pcm.data.slice(a * 2, b * 2);
  const frames = b - a;
  if (a > 0) {
    const n = Math.min(frames, Math.trunc(0.01 * SR));
    for (let i = 0; i < n * 2; i++) data[i] *= (i >> 1) / (n - 1);
  }
  if (b < pcm.frames) {
    const n = Math.min(frames, Math.trunc(TAIL_KEEP * SR));
    const from = (frames - n) * 2;
    for (let i = 0; i < n * 2; i++) data[from + i] *= 1 - (i >> 1) / (n - 1);
  }
  return { data, frames };
}

const SIZE = 4096;
const HALF = SIZE / 2;

/** Magnitudes of a real 4096-point FFT, done as one complex 2048-point FFT. */
class Spectrum {
  readonly mag = new Float64Array(HALF + 1);
  private re = new Float64Array(HALF);
  private im = new Float64Array(HALF);
  private cos = new Float64Array(HALF);
  private sin = new Float64Array(HALF);
  private rev = new Uint16Array(HALF);
  private win = new Float64Array(SIZE);

  constructor(private pcm: Pcm) {
    for (let i = 0; i < HALF; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / SIZE);
      this.sin[i] = Math.sin((2 * Math.PI * i) / SIZE);
      let r = 0;
      for (let b = 0; b < 11; b++) r |= ((i >> b) & 1) << (10 - b);
      this.rev[i] = r;
    }
    for (let i = 0; i < SIZE; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1));
  }

  /** Window centred on time t (seconds). */
  at(t: number): void {
    const { re, im, cos, sin, rev, win, mag } = this;
    const { data, frames } = this.pcm;
    const start = Math.trunc(t * SR) - HALF;
    const mono = (i: number): number => {
      const f = start + i;
      return f < 0 || f >= frames ? 0 : ((data[f * 2] + data[f * 2 + 1]) / 65536) * win[i];
    };
    for (let i = 0; i < HALF; i++) {
      re[rev[i]] = mono(2 * i);
      im[rev[i]] = mono(2 * i + 1);
    }
    for (let len = 2; len <= HALF; len <<= 1) {
      const half = len >> 1;
      const step = SIZE / len;
      for (let i = 0; i < HALF; i += len) {
        for (let j = 0; j < half; j++) {
          const c = cos[j * step];
          const s = -sin[j * step];
          const p = i + j;
          const q = p + half;
          const tr = re[q] * c - im[q] * s;
          const ti = re[q] * s + im[q] * c;
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
      }
    }
    mag[0] = Math.abs(re[0] + im[0]);
    mag[HALF] = Math.abs(re[0] - im[0]);
    for (let k = 1; k < HALF; k++) {
      const n = HALF - k;
      const er = (re[k] + re[n]) / 2;
      const ei = (im[k] - im[n]) / 2;
      const or = (im[k] + im[n]) / 2;
      const oi = (re[n] - re[k]) / 2;
      const c = cos[k];
      const s = -sin[k];
      mag[k] = Math.hypot(er + or * c - oi * s, ei + or * s + oi * c);
    }
  }
}

function percentile(values: number[], p: number): number {
  const v = Float64Array.from(values).sort();
  const at = (v.length - 1) * (p / 100);
  const lo = Math.floor(at);
  const hi = Math.min(v.length - 1, lo + 1);
  return v[lo] + (v[hi] - v[lo]) * (at - lo);
}

/** One set of logarithmic bands from 45 Hz to 13 kHz, with its own smoothing state. */
class Bands {
  private lo: Int32Array;
  private hi: Int32Array;
  private center: Float64Array;
  private top = new Float64Array(0);
  private refs: number[][] = [];
  readonly cur: Float64Array;

  constructor(readonly n: number) {
    const edge = (i: number) => 45 * (13000 / 45) ** (i / n);
    const bin = SR / SIZE;
    this.lo = Int32Array.from({ length: n }, (_, i) => Math.ceil(edge(i) / bin));
    this.hi = Int32Array.from({ length: n }, (_, i) => Math.ceil(edge(i + 1) / bin)); // exclusive
    this.center = Float64Array.from({ length: n }, (_, i) => Math.sqrt(edge(i) * edge(i + 1)) / bin);
    this.cur = new Float64Array(n);
  }

  private db(mag: Float64Array, i: number): number {
    let v = 0;
    if (this.hi[i] - this.lo[i] > 1) {
      for (let k = this.lo[i]; k < this.hi[i]; k++) if (mag[k] > v) v = mag[k];
    } else {
      // the low bands are narrower than one FFT bin: interpolate instead
      const k = Math.floor(this.center[i]);
      v = mag[k] + (mag[k + 1] - mag[k]) * (this.center[i] - k);
    }
    return 20 * Math.log10(v + 1e-6);
  }

  addReference(mag: Float64Array): void {
    this.refs.push(Array.from({ length: this.n }, (_, i) => this.db(mag, i)));
  }

  /** The song's own loud level per band, smoothed over 9 bands, so quiet songs still move. */
  finishReference(): void {
    const { n, refs } = this;
    const p = Array.from({ length: n }, (_, i) => percentile(refs.map((r) => r[i]), 97));
    this.top = Float64Array.from({ length: n }, (_, i) => {
      let s = 0;
      for (let k = -4; k <= 4; k++) s += p[Math.min(n - 1, Math.max(0, i + k))];
      return s / 9;
    });
    this.refs = [];
  }

  step(mag: Float64Array, rise: number, fall: number): void {
    for (let i = 0; i < this.n; i++) {
      const level = Math.max(0, (this.db(mag, i) - this.top[i] + 34) / 38);
      const target = Math.tanh(level ** 1.7 * 1.05);
      this.cur[i] += (target - this.cur[i]) * (target > this.cur[i] ? rise : fall);
    }
  }
}

export function frameCount(pcm: Pcm, fps: number): number {
  return Math.max(1, Math.ceil((pcm.frames / SR) * fps - 1e-6));
}

export function analyse(pcm: Pcm, fps: number): Analysis {
  const frames = frameCount(pcm, fps);
  const spec = new Spectrum(pcm);
  const b48 = new Bands(48);
  const b42 = new Bands(42);
  const bin = SR / SIZE;
  const lowA = Math.floor(30 / bin) + 1;
  const lowB = Math.ceil(140 / bin);
  const bassOf = (): number => {
    let s = 0;
    for (let k = lowA; k < lowB; k++) s += spec.mag[k] ** 2;
    return Math.sqrt(s / (lowB - lowA));
  };

  const refBass: number[] = [];
  for (let i = 0; i * 0.25 < pcm.frames / SR; i++) {
    spec.at(i * 0.25);
    b48.addReference(spec.mag);
    b42.addReference(spec.mag);
    refBass.push(bassOf());
  }
  b48.finishReference();
  b42.finishReference();
  const bassLo = percentile(refBass, 25);
  const bassHi = percentile(refBass, 98);

  const out: Analysis = {
    fps,
    frames,
    bars48: new Float32Array(frames * 48),
    bars42: new Float32Array(frames * 42),
    bass: new Float32Array(frames),
    energy: new Float32Array(frames),
  };
  const k = 60 / fps;
  const [rise, fall, bassRise, bassFall] = [0.4, 0.87, 0.55, 0.91].map((v) => 1 - v ** k);
  const follow = 1 - 0.9 ** k;
  let bass = 0;
  let energy = 0;
  for (let f = -Math.trunc(fps); f < frames; f++) {
    spec.at(Math.max(0, f / fps));
    b48.step(spec.mag, rise, fall);
    b42.step(spec.mag, rise, fall);
    const b = Math.min(1, Math.max(0, (bassOf() - bassLo) / (bassHi - bassLo + 1e-9)));
    bass += (b - bass) * (b > bass ? bassRise : bassFall);
    energy += (b48.cur.reduce((p, q) => p + q) / 48 - energy) * follow;
    if (f >= 0) {
      out.bars48.set(b48.cur, f * 48);
      out.bars42.set(b42.cur, f * 42);
      out.bass[f] = bass;
      out.energy[f] = energy;
    }
  }
  return out;
}
