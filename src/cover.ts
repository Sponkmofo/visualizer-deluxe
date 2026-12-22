import { accentFrom } from './render/color';
import { shrink, type Cover } from './render/scene';

/** Any image, cropped to its central square. Throws if the browser cannot read it. */
export async function coverFrom(blob: Blob): Promise<Cover> {
  const im = await createImageBitmap(blob);
  const side = Math.min(im.width, im.height);
  const image = shrink(im, (im.width - side) / 2, (im.height - side) / 2, side, Math.min(side, 1200));
  im.close();
  const ctx = image.getContext('2d')!;
  ctx.globalCompositeOperation = 'destination-over'; // see-through covers get a white back
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.globalCompositeOperation = 'source-over';
  const small = shrink(image, 0, 0, image.width, 96).getContext('2d')!;
  return { image, accent: accentFrom(small.getImageData(0, 0, 96, 96).data) };
}

/** A calm stand-in: a record on slate. */
export function blankCover(): Cover {
  const image = document.createElement('canvas');
  image.width = image.height = 900;
  const c = image.getContext('2d', { willReadFrequently: true })!;
  const g = c.createLinearGradient(0, 0, 900, 900);
  g.addColorStop(0, '#5d6b80');
  g.addColorStop(1, '#2a3342');
  c.fillStyle = g;
  c.fillRect(0, 0, 900, 900);
  const disc = (r: number, fill: string) => {
    c.fillStyle = fill;
    c.beginPath();
    c.arc(450, 450, r, 0, Math.PI * 2);
    c.fill();
  };
  disc(300, '#1b222d');
  c.strokeStyle = 'rgb(255 255 255 / 0.05)';
  c.lineWidth = 2;
  for (let r = 130; r < 295; r += 11) {
    c.beginPath();
    c.arc(450, 450, r, 0, Math.PI * 2);
    c.stroke();
  }
  disc(104, '#a9b7cc');
  disc(14, '#1b222d');
  return { image, accent: { h: 0.6, s: 0.34 } };
}

export interface Found {
  cover: Cover;
  source: 'Apple Music' | 'MusicBrainz';
}

const simple = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[([].*?[)\]]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** 0..1: how many words two names share. */
function alike(a: string, b: string): number {
  const x = new Set(simple(a).split(' ').filter(Boolean));
  const y = new Set(simple(b).split(' ').filter(Boolean));
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(Math.max(x.size, y.size), Math.min(x.size, y.size) + 2);
}

async function get(url: string, signal: AbortSignal): Promise<Response> {
  const limit = 'any' in AbortSignal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : signal;
  const r = await fetch(url, { signal: limit, referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!r.ok) throw new Error(`${r.status}`);
  return r;
}

async function apple(artist: string, name: string, isAlbum: boolean, signal: AbortSignal): Promise<Blob | null> {
  const q = new URLSearchParams({ term: `${artist} ${name}`, entity: isAlbum ? 'album' : 'song', limit: '5' });
  const { results } = (await (await get(`https://itunes.apple.com/search?${q}`, signal)).json()) as { results: { artistName?: string; collectionName?: string; trackName?: string; artworkUrl100?: string }[] };
  const best = results
    .map((r) => ({ url: r.artworkUrl100, who: alike(artist, r.artistName ?? ''), what: alike(name, (isAlbum ? r.collectionName : r.trackName) ?? '') }))
    // soundtracks and compilations are filed under other artists, so an exact album name is enough on its own
    .filter((r) => r.url && r.what >= 0.6 && (r.who >= 0.5 || (isAlbum && r.what === 1)))
    .sort((a, b) => b.who + b.what - a.who - a.what)[0];
  return best ? (await get(best.url!.replace('100x100bb', '1200x1200bb'), signal)).blob() : null;
}

async function musicBrainz(artist: string, name: string, isAlbum: boolean, signal: AbortSignal): Promise<Blob | null> {
  const quote = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;
  const kind = isAlbum ? 'release-group' : 'recording';
  const q = new URLSearchParams({ query: `${isAlbum ? 'releasegroup' : 'recording'}:${quote(name)} AND artist:${quote(artist)}`, limit: '3', fmt: 'json' });
  const r = (await (await get(`https://musicbrainz.org/ws/2/${kind}?${q}`, signal)).json()) as {
    'release-groups'?: { id: string; score: number }[];
    recordings?: { score: number; releases?: { 'release-group'?: { id: string } }[] }[];
  };
  const ids = isAlbum
    ? (r['release-groups'] ?? []).filter((g) => g.score >= 85).map((g) => g.id)
    : (r.recordings ?? []).filter((g) => g.score >= 85).flatMap((g) => (g.releases ?? []).map((x) => x['release-group']?.id ?? ''));
  for (const id of [...new Set(ids.filter(Boolean))].slice(0, 3)) {
    const img = await get(`https://coverartarchive.org/release-group/${id}/front-1200`, signal).then((x) => x.blob()).catch(() => null);
    if (img) return img;
  }
  return null;
}

/** Looks for a cover online. Sends the artist and the album (or the title when there is no album), nothing else. */
export async function searchCover(artist: string, album: string, title: string, signal: AbortSignal): Promise<Found | null> {
  const name = album || title;
  if (!artist || !name) return null;
  for (const [source, find] of [['Apple Music', apple], ['MusicBrainz', musicBrainz]] as const) {
    try {
      const blob = await find(artist, name, !!album, signal);
      // fetched as data, so the canvas can never become tainted
      if (blob) return { cover: await coverFrom(blob), source };
    } catch (e) {
      if (signal.aborted) return null;
      console.info(`Cover search on ${source} failed.`, e);
    }
  }
  return null;
}
