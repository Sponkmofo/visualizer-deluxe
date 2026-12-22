import type { Analysis, Pcm } from './dsp';
import type { SongReply, SongRequest } from './song.worker';

export interface LoadedAudio {
  pcm: Pcm;
  analysis: Analysis;
}

/** Why a song did not open, for the message on the page. */
export class SongError extends Error {
  constructor(
    readonly why: 'unreadable' | 'undecodable' | 'outdated' | 'short',
    cause?: unknown,
  ) {
    super(why, { cause });
  }
}

const COPY_LIMIT = 200 * 1024 * 1024;

/**
 * Reads the whole song once, up front. On Android a chosen file can be a link into another app (Drive, a chat),
 * which may turn out empty or stop working halfway. Very large files are read piece by piece instead.
 */
export async function takeFile(file: File): Promise<File> {
  try {
    if (file.size > COPY_LIMIT) {
      await file.slice(0, 1024).arrayBuffer();
      return file;
    }
    const bytes = await file.arrayBuffer();
    if (bytes.byteLength) return new File([bytes], file.name, { type: file.type });
  } catch (e) {
    throw new SongError('unreadable', e);
  }
  throw new SongError('unreadable');
}

/** Decodes, trims and analyses a song in a worker. Aborting stops the worker at once. */
export async function loadAudio(file: File, fps: number, signal: AbortSignal): Promise<LoadedAudio> {
  const worker = new Worker(new URL('./song.worker.ts', import.meta.url), { type: 'module' });
  let answered = false;
  const ask = (m: SongRequest, move: Transferable[] = []) =>
    new Promise<SongReply>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<SongReply>) => {
        answered = true;
        resolve(e.data);
      };
      worker.onerror = (e) => {
        // a worker that fails without a message never loaded: its script is gone or the connection is
        reject(!answered && !e.message ? new SongError('outdated') : new Error(e.message || 'The audio worker stopped.'));
      };
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.postMessage(m, move);
    });
  try {
    signal.throwIfAborted();
    let r = await ask({ kind: 'file', file, fps });
    if (r.kind === 'cannot-decode') {
      const ctx = new OfflineAudioContext(2, 1, 44100); // decodes straight to 44.1 kHz
      const buf = await ctx.decodeAudioData(await file.arrayBuffer()).catch((e: unknown) => {
        throw new SongError('undecodable', e);
      });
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
