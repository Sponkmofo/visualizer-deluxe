import type { Names } from './render/scene';

export interface Tags extends Names {
  picture: Blob | null;
}

/** Title, artist, album and embedded cover. Never fails: a file without tags gives its own name as title. */
export async function readTags(file: File): Promise<Tags> {
  const { parseBlob, selectCover } = await import('music-metadata');
  const meta = await parseBlob(file, { duration: false }).catch(() => null);
  const c = meta?.common;
  let title = c?.title?.trim() ?? '';
  const artists = (c?.artists?.length ? c.artists : [c?.artist ?? '']).map((a) => a.trim()).filter(Boolean);
  let artist = [...new Set(artists)].join(', ');
  if (!title) {
    title = file.name.replace(/\.[^.]+$/, '').trim();
    const [a, ...rest] = title.split(' - '); // "Artist - Title.mp3"
    if (!artist && rest.length) [artist, title] = [a.replace(/^\d+\.?\s+/, '').trim(), rest.join(' - ').trim()];
  }
  const pic = selectCover(c?.picture);
  return { title, artist, album: c?.album?.trim() ?? '', picture: pic ? new Blob([pic.data as Uint8Array<ArrayBuffer>], { type: pic.format }) : null };
}
