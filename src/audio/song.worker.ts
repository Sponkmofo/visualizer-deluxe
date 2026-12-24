import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import { analyse, trimSilence, type Analysis, type Pcm } from './dsp';
import { PcmCollector } from './resample';

export type SongRequest =
  | { kind: 'file'; file: File; fps: number }
  | { kind: 'decoded'; channels: Float32Array<ArrayBuffer>[]; rate: number; fps: number };

export type SongReply =
  | { kind: 'done'; pcm: Pcm; analysis: Analysis }
  | { kind: 'cannot-decode' } // the page then tries decodeAudioData, which workers do not have
  | { kind: 'error'; message: string };

const reply = (m: SongReply, move: Transferable[] = []) => self.postMessage(m, { transfer: move });

async function decode(file: File): Promise<Pcm | null> {
  using input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const track = await input.getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) return null;
  let out: PcmCollector | null = null;
  const seconds = await track.computeDuration();
  for await (const sample of new AudioSampleSink(track).samples()) {
    out ??= new PcmCollector(sample.sampleRate, seconds);
    // frames before zero are encoder padding, not music
    const skip = Math.min(sample.numberOfFrames, Math.max(0, Math.round(-sample.timestamp * sample.sampleRate)));
    const planes: Float32Array[] = [];
    for (let planeIndex = 0; planeIndex < sample.numberOfChannels; planeIndex++) {
      const plane = new Float32Array(sample.numberOfFrames);
      sample.copyTo(plane, { format: 'f32-planar', planeIndex });
      planes.push(plane.subarray(skip));
    }
    sample.close();
    if (planes[0].length) out.add(planes);
  }
  return out && out.finish();
}

self.onmessage = async ({ data }: MessageEvent<SongRequest>) => {
  try {
    let pcm: Pcm | null = null;
    if (data.kind === 'file') {
      try {
        pcm = await decode(data.file);
      } catch (e) {
        console.warn('Streaming decode failed, trying the other decoder.', e);
      }
      if (!pcm || pcm.frames === 0) return reply({ kind: 'cannot-decode' });
    } else {
      const out = new PcmCollector(data.rate, data.channels[0].length / data.rate);
      out.add(data.channels);
      pcm = out.finish();
    }
    pcm = trimSilence(pcm);
    const analysis = analyse(pcm, data.fps);
    reply({ kind: 'done', pcm, analysis }, [pcm.data.buffer, analysis.bars48.buffer, analysis.bars42.buffer, analysis.bass.buffer, analysis.energy.buffer]);
  } catch (e) {
    reply({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
