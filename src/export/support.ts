import { videoBitrate } from '../config';

export interface VideoChoice {
  codec: string;
  hardwareAcceleration: 'prefer-hardware' | 'no-preference';
}

/** H.264 High if possible, else Main; graphics hardware if possible, else whatever the browser has. */
export async function pickVideo(width: number, height: number, fps: number): Promise<VideoChoice | null> {
  if (typeof VideoEncoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  const level = fps > 30 ? '2A' : '28';
  for (const hardwareAcceleration of ['prefer-hardware', 'no-preference'] as const) {
    for (const profile of ['6400', '4D00', '42E0']) {
      const codec = `avc1.${profile}${level}`;
      try {
        const r = await VideoEncoder.isConfigSupported({ codec, width, height, framerate: fps, bitrate: videoBitrate(fps), hardwareAcceleration, latencyMode: 'quality' });
        if (r.supported) return { codec, hardwareAcceleration };
      } catch {
        // this combination is unknown to the browser: try the next
      }
    }
  }
  return null;
}

export const isPhone: boolean =
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)); // iPads call themselves Macs

/** Frame rate this device should use, or null when it cannot make videos at all. */
export async function pickFps(): Promise<30 | 60 | null> {
  for (const fps of isPhone ? ([30] as const) : ([60, 30] as const)) if (await pickVideo(1080, 1920, fps)) return fps;
  return null;
}
