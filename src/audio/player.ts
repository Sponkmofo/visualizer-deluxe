import { SR, type Pcm } from './dsp';

const CHUNK = SR; // one second
const AHEAD = 3; // seconds scheduled in advance; background tabs only get one timer tick per second

/**
 * Plays 16-bit PCM by queueing one-second buffers back to back. The song never has to exist
 * as a full-size float AudioBuffer (about 200 MB for 10 minutes), and what you hear is exactly
 * what gets encoded.
 */
export class Player {
  private ctx: AudioContext | null = null;
  private pcm: Pcm | null = null;
  private live = new Set<AudioBufferSourceNode>();
  private timer = 0;
  private queued = 0; // next frame to schedule
  private startedAt = 0; // context time that matches song time zero
  private rest = 0; // position while paused
  playing = false;
  onend: () => void = () => {};

  load(pcm: Pcm | null): void {
    this.pause();
    this.pcm = pcm;
    this.rest = 0;
  }

  get duration(): number {
    return this.pcm ? this.pcm.frames / SR : 0;
  }

  get time(): number {
    if (!this.playing || !this.ctx) return this.rest;
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0) - this.startedAt;
    return Math.min(this.duration, Math.max(this.rest, heard));
  }

  /** False when the browser refuses to start sound without a tap. */
  async play(): Promise<boolean> {
    if (!this.pcm || this.playing) return this.playing;
    if (!this.ctx) {
      // play even when an iPhone's mute switch is on, like any music app
      const session = (navigator as { audioSession?: { type: string } }).audioSession;
      if (session) session.type = 'playback';
      this.ctx = new AudioContext({ sampleRate: SR });
    }
    const pcm = this.pcm;
    // without a user gesture resume() can stay pending forever
    await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
    if (this.ctx.state !== 'running' || this.pcm !== pcm || this.playing) return this.playing;
    if (this.rest >= this.duration - 0.05) this.rest = 0;
    this.queued = Math.round(this.rest * SR);
    this.startedAt = this.ctx.currentTime + 0.05 - this.rest;
    this.playing = true;
    this.fill();
    this.timer = window.setInterval(() => this.fill(), 500);
    return true;
  }

  pause(): void {
    if (!this.playing) return;
    this.rest = this.time;
    this.stop();
  }

  seek(t: number): void {
    const again = this.playing;
    if (again) this.stop();
    this.rest = Math.min(this.duration, Math.max(0, t));
    if (again) void this.play();
  }

  private stop(): void {
    this.playing = false;
    clearInterval(this.timer);
    for (const n of this.live) {
      n.onended = null;
      n.stop();
      n.disconnect();
    }
    this.live.clear();
  }

  private fill(): void {
    const { ctx, pcm } = this;
    if (!ctx || !pcm || !this.playing) return;
    while (this.queued < pcm.frames && this.queued / SR + this.startedAt < ctx.currentTime + AHEAD) {
      const n = Math.min(CHUNK, pcm.frames - this.queued);
      const buf = ctx.createBuffer(2, n, SR);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0, j = this.queued * 2 + c; i < n; i++, j += 2) d[i] = pcm.data[j] / 32768;
      }
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(ctx.destination);
      node.start(this.startedAt + this.queued / SR);
      this.live.add(node);
      this.queued += n;
      const last = this.queued >= pcm.frames;
      node.onended = () => {
        this.live.delete(node);
        if (last && this.playing) {
          this.stop();
          this.rest = 0;
          this.onend();
        }
      };
    }
  }
}
