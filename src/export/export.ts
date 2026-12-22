import type { LoadedAudio } from '../audio/load';
import { AUDIO_BITRATE, videoBitrate } from '../config';
import type { Scene } from '../render/scene';
import type { FromWorker, ToWorker } from './export.worker';
import { isPhone } from './support';

const PREFIX = 'video-';
// Each open tab owns its files for as long as it holds this lock, so tabs never delete each other's videos.
const tab = crypto.randomUUID();
if (navigator.locks) void navigator.locks.request(PREFIX + tab, () => new Promise(() => {}));

const folder = async () => navigator.storage.getDirectory();

/** Removes this tab's earlier videos and those of tabs that are gone. */
export async function cleanUp(): Promise<void> {
  try {
    const held = navigator.locks ? ((await navigator.locks.query()).held ?? []).map((l) => l.name ?? '') : [];
    const dir = await folder();
    for await (const name of dir.keys()) {
      if (!name.startsWith(PREFIX)) continue;
      const owner = name.slice(0, PREFIX.length + tab.length);
      if (owner === PREFIX + tab || !held.includes(owner)) await dir.removeEntry(name).catch(() => {});
    }
  } catch {
    // no private file system here: nothing to clean
  }
}

/** True when the browser reports clearly too little space for this video. */
export async function lowOnSpace(seconds: number, fps: number): Promise<boolean> {
  const e = await navigator.storage?.estimate?.().catch(() => null);
  if (!e?.quota) return false;
  return e.quota - (e.usage ?? 0) < ((videoBitrate(fps) + AUDIO_BITRATE) / 8) * seconds * 1.1;
}

export class Cancelled extends Error {}

/** Renders the whole song to an MP4 in a worker. */
export async function exportVideo(
  scene: Scene,
  audio: LoadedAudio,
  fileName: string,
  signal: AbortSignal,
  progress: (time: number, share: number) => void,
): Promise<File> {
  await cleanUp();
  const temp = `${PREFIX}${tab}-${Date.now()}.mp4`;
  const worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
  const post = (m: ToWorker, move: Transferable[] = []) => worker.postMessage(m, move);
  const { pcm, analysis } = audio;

  // phones freeze hidden pages: stop cleanly between two frames, and keep the screen on meanwhile
  let screen: WakeLockSentinel | null = null;
  const awake = async () => {
    if (document.visibilityState === 'visible') screen = await navigator.wakeLock?.request('screen').catch(() => null);
  };
  const visibility = () => {
    if (document.visibilityState === 'visible') {
      void awake();
      post({ kind: 'resume' });
    } else if (isPhone) post({ kind: 'pause' });
  };
  document.addEventListener('visibilitychange', visibility);
  void awake();

  try {
    const buffer = await new Promise<ArrayBuffer | null>((resolve, reject) => {
      const stop = () => {
        post({ kind: 'cancel' });
        setTimeout(() => reject(new Cancelled()), 3000); // in case the encoder hangs
      };
      if (signal.aborted) return reject(new Cancelled());
      signal.addEventListener('abort', stop, { once: true });
      worker.onerror = (e) => reject(new Error(e.message || 'The video worker stopped.'));
      worker.onmessage = ({ data: m }: MessageEvent<FromWorker>) => {
        if (m.kind === 'need-audio') {
          const data = pcm.data.slice(m.from * 2, m.to * 2);
          post({ kind: 'audio', data }, [data.buffer]);
        } else if (m.kind === 'progress') progress(m.time, m.share);
        else if (m.kind === 'done') resolve(m.buffer);
        else if (m.kind === 'cancelled') reject(new Cancelled());
        else reject(Object.assign(new Error(m.message), { name: m.name }));
      };
      post({ kind: 'start', job: { scene, analysis, frames: pcm.frames, temp } });
    });
    const data = buffer ?? (await (await (await folder()).getFileHandle(temp)).getFile());
    return new File([data], fileName, { type: 'video/mp4' });
  } catch (e) {
    void folder().then((d) => d.removeEntry(temp)).catch(() => {});
    throw e;
  } finally {
    document.removeEventListener('visibilitychange', visibility);
    void (screen as WakeLockSentinel | null)?.release().catch(() => {});
    worker.terminate();
  }
}
