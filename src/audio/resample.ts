import { SR, type Pcm } from './dsp';

const TAPS = 24; // on each side
const PHASES = 512;

/**
 * Collects decoded audio of any sample rate and channel count into 16-bit stereo at 44.1 kHz.
 * Works block by block, so the full-size original never has to be in memory.
 */
export class PcmCollector {
  private out: Int16Array<ArrayBuffer>;
  private frames = 0;
  private ratio: number;
  private table: Float32Array | null = null;
  private half = TAPS;
  // history of input that later output still needs
  private left = new Float32Array(0);
  private right = new Float32Array(0);
  private origin = 0; // input index of left[0]

  constructor(rate: number, expectedSeconds: number) {
    this.out = new Int16Array(Math.max(SR, Math.ceil((expectedSeconds + 0.5) * SR)) * 2);
    this.ratio = rate / SR;
    if (rate === SR) return;
    const cut = Math.min(1, 1 / this.ratio) * 0.96;
    this.half = Math.ceil(TAPS / cut);
    // windowed sinc, sampled finely enough that linear interpolation between phases is inaudible
    this.table = new Float32Array(this.half * PHASES + 2);
    for (let i = 0; i < this.table.length; i++) {
      const x = i / PHASES;
      const w = x >= this.half ? 0 : 0.42 + 0.5 * Math.cos((Math.PI * x) / this.half) + 0.08 * Math.cos((2 * Math.PI * x) / this.half);
      this.table[i] = (x === 0 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x)) * w;
    }
    this.left = new Float32Array(this.half);
    this.right = new Float32Array(this.half);
    this.origin = -this.half;
  }

  add(channels: Float32Array[]): void {
    const [l, r] = toStereo(channels);
    if (!this.table) {
      this.reserve(l.length);
      for (let i = 0; i < l.length; i++) this.push(l[i], r[i]);
      return;
    }
    this.left = concat(this.left, l);
    this.right = concat(this.right, r);
    this.run(this.origin + this.left.length - this.half);
  }

  finish(): Pcm {
    if (this.table) {
      const end = this.origin + this.left.length;
      const pad = new Float32Array(this.half + 1);
      this.left = concat(this.left, pad);
      this.right = concat(this.right, pad);
      this.run(end);
    }
    return { data: this.out, frames: this.frames };
  }

  /** Writes every output frame whose position lies before input index `limit`. */
  private run(limit: number): void {
    const { half, left, right, origin, ratio } = this;
    const table = this.table!;
    this.reserve(Math.ceil(Math.max(0, limit) / ratio) - this.frames + 2);
    for (;;) {
      const pos = this.frames * ratio;
      if (pos >= limit) break;
      const base = Math.floor(pos);
      const frac = pos - base;
      let a = 0;
      let b = 0;
      const from = base - half + 1;
      for (let k = 0; k < half * 2; k++) {
        const x = Math.abs(k - half + 1 - frac) * PHASES;
        const i = x | 0;
        if (i >= half * PHASES) continue;
        const w = table[i] + (table[i + 1] - table[i]) * (x - i);
        a += left[from + k - origin] * w;
        b += right[from + k - origin] * w;
      }
      this.push(a, b);
    }
    const keep = Math.max(0, Math.floor(this.frames * ratio) - half - origin);
    this.left = left.slice(keep);
    this.right = right.slice(keep);
    this.origin += keep;
  }

  private push(l: number, r: number): void {
    const i = this.frames++ * 2;
    this.out[i] = Math.max(-32768, Math.min(32767, Math.round(l * 32768)));
    this.out[i + 1] = Math.max(-32768, Math.min(32767, Math.round(r * 32768)));
  }

  private reserve(more: number): void {
    const need = (this.frames + more) * 2;
    if (need <= this.out.length) return;
    const bigger = new Int16Array(Math.max(need, Math.ceil(this.out.length * 1.3)));
    bigger.set(this.out.subarray(0, this.frames * 2));
    this.out = bigger;
  }
}

function concat(a: Float32Array, b: Float32Array): Float32Array<ArrayBuffer> {
  const c = new Float32Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
}

/** Mono is doubled; surround is folded down with the usual -3 dB for centre and rears. */
function toStereo(ch: Float32Array[]): [Float32Array, Float32Array] {
  if (ch.length === 1) return [ch[0], ch[0]];
  if (ch.length < 5) return [ch[0], ch[1]];
  const n = ch[0].length;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const rear = ch.length >= 6 ? 4 : 3; // 5.1 has the bass channel in between
  const g = 1 / (1 + 2 * Math.SQRT1_2);
  for (let i = 0; i < n; i++) {
    const c = ch[2][i] * Math.SQRT1_2;
    l[i] = (ch[0][i] + c + ch[rear][i] * Math.SQRT1_2) * g;
    r[i] = (ch[1][i] + c + ch[rear + 1][i] * Math.SQRT1_2) * g;
  }
  return [l, r];
}
