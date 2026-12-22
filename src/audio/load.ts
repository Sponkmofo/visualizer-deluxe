import type { Analysis, Pcm } from './dsp';
import type { SongReply, SongRequest } from './song.worker';

export interface LoadedAudio {
  pcm: Pcm;
  analysis: Analysis;
}

/** Decodes, trims and analyses a song in a worker. Aborting stops the worker at once. */
export async function loadAudio(file: File, fps: number, signal: AbortSignal): Promise<LoadedAudio> {
  const worker = new Worker(new URL('./song.worker.ts', import.meta.url), { type: 'module' });
  const ask = (m: SongRequest, move: Transferable[] = []) =>
    new Promise<SongReply>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<SongReply>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message || 'The audio worker stopped.'));
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.postMessage(m, move);
    });
  try {
    signal.throwIfAborted();
    let r = await ask({ kind: 'file', file, fps });
    if (r.kind === 'cannot-decode') {
      const ctx = new OfflineAudioContext(2, 1, 44100); // decodes straight to 44.1 kHz
      const buf = await ctx.decodeAudioData(await file.arrayBuffer());
      signal.throwIfAborted();
      const channels = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i).slice());
      r = await ask({ kind: 'decoded', channels, rate: buf.sampleRate, fps }, channels.map((c) => c.buffer));
    }
    if (r.kind !== 'done') throw new Error(r.kind === 'error' ? r.message : 'No audio found.');
    return { pcm: r.pcm, analysis: r.analysis };
  } finally {
    worker.terminate();
  }
}
