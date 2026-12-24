import { AudioSample, AudioSampleSource, BufferTarget, canEncodeAudio, Mp4OutputFormat, Output, Quality, StreamTarget, type StreamTargetChunk, VideoSample, VideoSampleSource } from 'mediabunny';
import type { Analysis } from '../audio/dsp';
import { AUDIO_BITRATE, QUANTIZER, QUANTIZER_MOVING, videoBitrate } from '../config';
import { Painter } from '../render/painter';
import type { Scene } from '../render/scene';
import { pickVideo } from './support';
import { YuvPicture } from './yuv';

const SR = 44100;

export interface Job {
  scene: Scene;
  analysis: Analysis;
  /** Length of the song in audio frames. */
  frames: number;
  /** Name of the temporary file. */
  temp: string;
}

export type ToWorker = { kind: 'start'; job: Job } | { kind: 'audio'; data: Int16Array<ArrayBuffer> } | { kind: 'pause' } | { kind: 'resume' } | { kind: 'cancel' };

export type FromWorker =
  | { kind: 'need-audio'; from: number; to: number }
  | { kind: 'progress'; time: number; share: number }
  | { kind: 'done'; buffer: ArrayBuffer | null } // null: the video is in the temporary file
  | { kind: 'cancelled' }
  | { kind: 'error'; name: string; message: string };

// exists in workers only, so TypeScript's page library does not list it
interface SyncFile {
  write(data: Uint8Array<ArrayBuffer>, options: { at: number }): number;
  flush(): void;
  close(): void;
}
type WorkerFile = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncFile> };

const send = (m: FromWorker, move: Transferable[] = []) => self.postMessage(m, { transfer: move });

let cancelled = false;
let gate: { wait: Promise<void>; open: () => void } | null = null;
let gotAudio: (d: Int16Array) => void = () => {};

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.kind === 'audio') gotAudio(data.data);
  else if (data.kind === 'cancel') {
    cancelled = true;
    gate?.open();
  } else if (data.kind === 'pause') {
    if (!gate) {
      let open = () => {};
      const wait = new Promise<void>((resolve) => (open = resolve));
      gate = { wait, open };
    }
  } else if (data.kind === 'resume') {
    gate?.open();
    gate = null;
  } else {
    render(data.job).catch((e: unknown) => {
      const err = e instanceof Error || e instanceof DOMException ? e : new Error(String(e));
      send({ kind: 'error', name: err.name, message: err.message });
    });
  }
};

/** The song stays on the page, which hands over one second at a time. */
function audioPart(from: number, to: number): Promise<Int16Array> {
  return new Promise((resolve) => {
    gotAudio = resolve;
    send({ kind: 'need-audio', from, to });
  });
}

/** Writes straight to a private temporary file, so the video never has to fit in memory. */
async function openTarget(temp: string): Promise<{ target: StreamTarget | BufferTarget; memory: BufferTarget | null }> {
  try {
    const dir = await navigator.storage.getDirectory();
    const file = await ((await dir.getFileHandle(temp, { create: true })) as WorkerFile).createSyncAccessHandle();
    const stream = new WritableStream<StreamTargetChunk>({
      write(c) {
        const bytes = c.data as Uint8Array<ArrayBuffer>;
        if (file.write(bytes, { at: c.position }) !== bytes.length) throw new DOMException('Out of space', 'QuotaExceededError');
      },
      close() {
        file.flush();
        file.close();
      },
      abort: () => file.close(),
    });
    return { target: new StreamTarget(stream, { chunked: true, chunkSize: 2 ** 21 }), memory: null };
  } catch (e) {
    console.warn('No temporary file available (private window?), keeping the video in memory.', e);
    const memory = new BufferTarget();
    return { target: memory, memory };
  }
}

async function render({ scene, analysis, frames, temp }: Job): Promise<void> {
  const { fps } = analysis;
  const total = frames / SR;
  const video = await pickVideo(scene.W, scene.H, fps);
  if (!video) throw new DOMException('No H.264 encoder for this size.', 'NotSupportedError');
  const audioQuality = new Quality({ bitrate: AUDIO_BITRATE });
  if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR, quality: audioQuality }))) {
    (await import('@mediabunny/aac-encoder')).registerAacEncoder();
  }

  const canvas = new OffscreenCanvas(scene.W, scene.H);
  // pixels are read back every frame; moving backgrounds redraw everything, which the graphics card does faster
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: !scene.back })!;
  const painter = new Painter(ctx, scene);
  const yuv = new YuvPicture(scene.W, scene.H);
  const { target, memory } = await openTarget(temp);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const picture = new VideoSampleSource({
    codec: 'avc',
    fullCodecString: video.codec,
    hardwareAcceleration: video.hardwareAcceleration,
    latencyMode: 'quality',
    // Constant quality keeps the still cover equally sharp in every frame. Encoders without it get a bitrate.
    quality: new Quality({ quantizer: scene.vinyl || scene.back?.kind === 'glass' ? QUANTIZER_MOVING : QUANTIZER, bitrate: videoBitrate(fps), bitrateMode: 'variable' }),
    keyFrameInterval: 10, // the cover never moves, so more key frames only waste space
  });
  const sound = new AudioSampleSource({ codec: 'aac', quality: audioQuality });
  output.addVideoTrack(picture, { frameRate: fps });
  output.addAudioTrack(sound);

  try {
    await output.start();
    const n = scene.viz?.count ?? 48;
    const levels = n === 48 ? analysis.bars48 : analysis.bars42;
    let heard = 0;
    let breath = performance.now();
    let told = 0;
    for (let i = 0; i < analysis.frames; i++) {
      if (gate) await gate.wait;
      if (cancelled) break;
      const t = i / fps;
      while (heard < frames && heard / SR <= t + 0.5) {
        const to = Math.min(frames, heard + SR);
        const part = await audioPart(heard, to);
        const planar = new Float32Array(part.length);
        const half = part.length / 2;
        for (let k = 0; k < half; k++) {
          planar[k] = part[k * 2] / 32768;
          planar[half + k] = part[k * 2 + 1] / 32768;
        }
        const sample = new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: 2, sampleRate: SR, timestamp: heard / SR });
        await sound.add(sample);
        sample.close();
        heard = to;
      }
      painter.paint(t, levels.subarray(i * n, i * n + n), analysis.bass[i], analysis.energy[i]);
      yuv.update(ctx, painter.changed);
      const shot = new VideoSample(yuv.frame(t, Math.min(1 / fps, total - t)));
      await picture.add(shot); // waits whenever the encoder falls behind
      shot.close();
      const now = performance.now();
      if (now - breath > 100) {
        // let messages such as "cancel" through
        await new Promise((r) => setTimeout(r));
        breath = performance.now();
      }
      if (now - told > 200) {
        told = now;
        send({ kind: 'progress', time: t, share: i / analysis.frames });
      }
    }
    if (cancelled) {
      await output.cancel();
      return send({ kind: 'cancelled' });
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  const buffer = memory?.buffer ?? null;
  send({ kind: 'done', buffer }, buffer ? [buffer] : []);
}
