import './style.css';
import { loadAudio, SongError, takeFile, type LoadedAudio } from './audio/load';
import { Player } from './audio/player';
import { SITE_NAME } from './config';
import { blankCover, coverFrom, searchCover } from './cover';
import { Cancelled, cleanUp, exportVideo, lowOnSpace } from './export/export';
import { isPhone, pickFps } from './export/support';
import { css, playerPalette } from './render/color';
import { FORMATS, type Style } from './render/layouts';
import { Painter } from './render/painter';
import { buildScene, closeScene, type Cover, type Names, type Scene } from './render/scene';
import { loadFonts } from './render/text';
import { readTags } from './tags';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('preview');
const video = $<HTMLVideoElement>('video');
const fields = { title: $<HTMLInputElement>('title'), artist: $<HTMLInputElement>('artist'), album: $<HTMLInputElement>('album') };
const calm = matchMedia('(prefers-reduced-motion: reduce)');

document.title = SITE_NAME;

type Phase = 'empty' | 'loading' | 'edit' | 'rendering' | 'done';
let phase: Phase = 'empty';
let format = FORMATS.find((f) => f.id === remembered('format')) ?? FORMATS[0];
let style = lastStyle();
let fps: 30 | 60 = 30; // settled by `checked`
let canRender = true;
let audio: LoadedAudio | null = null;
/** The embedded or found cover, and the user's own choice, which wins. */
let foundCover: Cover | null = null;
let ownCover: Cover | null = null;
let result: { file: File; url: string } | null = null;
let songJob = new AbortController(); // everything that belongs to the current song
let searchJob = new AbortController();
let renderJob: AbortController | null = null;
const player = new Player();
const blank = blankCover();

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage is blocked: the choice just isn't remembered
  }
}

/** The style last used with this format, else its first one. */
function lastStyle(): Style {
  const id = remembered(`style-${format.id}`);
  return format.styles.find((s) => s.id === id) ?? format.styles[0];
}

// ---------------------------------------------------------------- preview

let painter: Painter | null = null;
let wanted = 0; // counts every change; `built` is the change the preview shows
let built = 0;
let builder: Promise<void> | null = null;
let frameTime = 0; // position shown while rendering

const currentCover = () => ownCover ?? foundCover;
const names = (): Names => ({ title: fields.title.value.trim(), artist: fields.artist.value.trim(), album: fields.album.value.trim() });
const sample: Names = { title: 'Your song', artist: 'Your artist name', album: 'Your album' };

/** Draws what is on the page now. One at a time: changes made meanwhile are drawn once, together, afterwards. */
function refresh(): Promise<void> {
  wanted++;
  builder ??= (async () => {
    try {
      while (built !== wanted) {
        const now = wanted;
        await rebuild().catch((e: unknown) => {
          if (now === wanted) throw e; // otherwise something newer is waiting: try that
        });
        built = now;
      }
    } finally {
      builder = null;
    }
  })();
  return builder;
}

const redraw = () => void refresh().catch((e: unknown) => console.error('The preview could not be drawn.', e));

/** Finished scenes, the latest last, as long as cover and names stay the same: going back to one is then free. */
const kept = new Map<string, Scene>();
const KEEP = isPhone ? 3 : 6;
let keptFor: { cover: Cover; words: string } | null = null;

async function rebuild(): Promise<void> {
  const { look } = style;
  const cover = currentCover() ?? blank;
  const text = audio ? names() : sample;
  const total = audio ? player.duration : 214;
  const words = JSON.stringify([text, total]);
  const same = keptFor?.cover === cover && keptFor.words === words;
  let scene = same ? kept.get(look) : undefined;
  if (!scene) {
    await loadFonts(Object.values(text));
    scene = await buildScene(look, cover, text, total);
  }
  const stale = same ? [] : [...kept.values()];
  if (!same) {
    kept.clear();
    keptFor = { cover, words };
  }
  kept.delete(look);
  kept.set(look, scene);
  if (canvas.width !== scene.W || canvas.height !== scene.H) [canvas.width, canvas.height] = [scene.W, scene.H];
  shapeFrame(scene.W / scene.H);
  painter = new Painter(canvas.getContext('2d')!, scene);
  stale.forEach(closeScene);
  for (const [old, unused] of kept) {
    if (kept.size <= KEEP) break;
    closeScene(unused);
    kept.delete(old);
  }
  tint();
  paint();
}

const shapeFrame = (r: number) => $('frame').style.setProperty('--r', String(r));

/** Leaves only the scene on show: rendering needs the memory more. */
function keepOnlyCurrent(): void {
  for (const [look, scene] of kept) {
    if (scene === painter?.scene) continue;
    closeScene(scene);
    kept.delete(look);
  }
}

let later = 0;
function refreshSoon(): void {
  clearTimeout(later);
  later = window.setTimeout(redraw, 120);
}

/** The page wears the colours of the current cover. */
function tint(): void {
  const c = playerPalette((currentCover() ?? blank).accent);
  const root = document.documentElement.style;
  const set = { top: c.gradient[0], mid: c.gradient[1], low: c.gradient[2], soft: c.soft, light: c.light, ink: c.ink, card: c.card };
  for (const [k, v] of Object.entries(set)) root.setProperty(`--${k}`, css(v));
  document.querySelector('meta[name=theme-color]')!.setAttribute('content', css(c.gradient[0]));
}

function paint(): void {
  if (!painter) return;
  const n = painter.scene.viz?.count ?? 48;
  if (!audio) {
    // a gentle made-up song for the empty page
    const t = calm.matches ? 41 : 41 + performance.now() / 1000;
    const bars = Float32Array.from({ length: n }, (_, i) => {
      const wave = Math.sin(i * 0.9 + t * 1.7) * Math.sin(i * 0.37 - t * 1.1) + 0.5 * Math.sin(i * 1.7 + t * 2.3);
      return 0.42 + 0.2 * wave;
    });
    painter.paint(t % painter.scene.total, bars, 0.2, 0.42);
    return;
  }
  const t = phase === 'rendering' ? frameTime : player.time;
  const a = audio.analysis;
  const f = Math.min(a.frames - 1, Math.floor(t * a.fps + 1e-3));
  painter.paint(t, (n === 48 ? a.bars48 : a.bars42).subarray(f * n, f * n + n), a.bass[f], a.energy[f]);
}

let painted = 0;
function loop(now = 0): void {
  // at the frame rate of the video: phones with fast screens would only waste power on more
  if ((phase === 'edit' ? player.playing : phase === 'empty' && !calm.matches) && now - painted > 1000 / fps - 4) {
    painted = now;
    paint();
  }
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- page state

function show(): void {
  const song = phase === 'edit' || phase === 'rendering' || phase === 'done';
  document.body.classList.toggle('has-song', song);
  $('form').hidden = phase === 'rendering' || phase === 'done';
  $('details').hidden = phase !== 'edit';
  $('choose').hidden = phase === 'edit';
  $<HTMLButtonElement>('choose').disabled = phase === 'loading' || !canRender;
  $('choose').textContent = phase === 'loading' ? 'Reading the song…' : 'Choose a song';
  $('render').hidden = $('tabs').hidden = $('other').hidden = phase !== 'edit';
  $('intro').hidden = phase === 'edit';
  $('working').hidden = phase !== 'rendering';
  $('done').hidden = phase !== 'done';
  video.hidden = phase !== 'done';
  canvas.hidden = phase === 'done';

  const tap = $<HTMLButtonElement>('tap');
  tap.hidden = phase === 'rendering' || phase === 'done' || !canRender;
  tap.disabled = phase === 'loading';
  $('drop').hidden = phase !== 'empty' && phase !== 'loading';
  $('drop').classList.toggle('busy', phase === 'loading');
  $('drop').firstElementChild!.textContent = phase === 'loading' ? 'Reading the song…' : 'Drop a song here';
  $('drop').lastElementChild!.textContent = phase === 'loading' ? '' : 'or click to choose';
  $('play').toggleAttribute('hidden', phase !== 'edit' || player.playing);
  $('tapLabel').textContent = phase === 'edit' ? (player.playing ? 'Pause preview' : 'Play preview') : phase === 'loading' ? 'Reading the song…' : 'Choose a song';

  const cover = currentCover();
  $('changeCover').textContent = cover ? 'Change cover' : 'Add a cover';
  $('coverButton').ariaLabel = $('changeCover').textContent;
  $('resetCover').hidden = !ownCover || !foundCover;
}

function go(next: Phase): void {
  phase = next;
  show();
}

function complain(text: string): void {
  $('message').textContent = text;
  $('message').hidden = !text;
}

const say = (text: string) => ($('status').textContent = text);

function coverChanged(note?: string): void {
  if (note !== undefined) $('coverNote').textContent = note;
  $<HTMLImageElement>('thumb').src = shrinkUrl(currentCover() ?? blank);
  show();
  redraw();
}

function shrinkUrl(c: Cover): string {
  const s = document.createElement('canvas');
  s.width = s.height = 168;
  const ctx = s.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c.image, 0, 0, 168, 168);
  return s.toDataURL('image/jpeg', 0.9);
}

// ---------------------------------------------------------------- song and cover

async function openSong(file: File): Promise<void> {
  if (!canRender || phase === 'rendering') return;
  songJob.abort();
  searchJob.abort();
  const job = (songJob = new AbortController());
  complain('');
  dropResult();
  player.load(null);
  audio = null;
  foundCover = ownCover = null;
  go('loading');
  redraw();
  try {
    await checked; // a song can be dropped before the browser has answered
    if (!canRender || job.signal.aborted) return;
    const song = await takeFile(file);
    const [tags, loaded] = await Promise.all([readTags(song), loadAudio(song, fps, job.signal)]);
    const cover = tags.picture ? await coverFrom(tags.picture).catch(() => null) : null;
    if (job.signal.aborted) return;
    if (loaded.pcm.frames < 4410) throw new SongError('short');
    audio = loaded;
    player.load(loaded.pcm);
    fields.title.value = tags.title;
    fields.artist.value = tags.artist;
    fields.album.value = tags.album;
    foundCover = cover;
    openTab('look');
    go('edit');
    coverChanged('');
    say('Song loaded.');
    if (!cover) void lookForCover();
    if (!calm.matches) await listen();
  } catch (e) {
    if (job.signal.aborted) return;
    console.error(e);
    go('empty');
    complain(trouble(e));
  }
}

function trouble(e: unknown): string {
  switch (e instanceof SongError ? e.why : '') {
    case 'unreadable':
      return isPhone
        ? 'Your phone didn’t hand over that file. If it’s in Google Drive or another app, download it to the phone first, then choose it from Downloads.'
        : 'That file is empty or can’t be opened. If it’s in a cloud folder, download it first.';
    case 'undecodable':
      return 'This browser can’t read that file. Try an MP3, M4A, FLAC, WAV or Ogg song.';
    case 'outdated':
      return 'Part of this page didn’t load. Check your connection, reload the page and choose the song again.';
    case 'short':
      return 'That song is too short to make a video.';
  }
  return `The song didn’t open. Reload the page and try again. (${e instanceof Error ? `${e.name}: ${e.message}` : String(e)})`;
}

/** Starts the preview. A device that refuses to play sound can still render. */
async function listen(): Promise<void> {
  await player.play().catch((e: unknown) => console.warn('No preview sound.', e));
  show();
}

let searched = '';
let searching = false;
async function lookForCover(): Promise<void> {
  const { title, artist, album } = names();
  const key = [artist, album || title].join('\n');
  if (key === searched && foundCover) return;
  searched = key;
  searchJob.abort();
  const job = (searchJob = new AbortController());
  if (!ownCover) $('coverNote').textContent = 'Looking for a cover online…';
  searching = true;
  const found = await searchCover(artist, album, title, job.signal);
  if (job.signal.aborted) return;
  searching = false;
  foundCover = found?.cover ?? null;
  if (ownCover) return show();
  coverChanged(found ? `Cover found on ${found.source}` : 'No cover found, using a record');
}

async function openCover(file: File): Promise<void> {
  try {
    ownCover = await coverFrom(file);
    complain('');
    coverChanged('Your own cover');
  } catch {
    complain('That image can’t be read. Try a JPEG, PNG or WebP.');
  }
}

function pick(input: HTMLInputElement): void {
  input.value = ''; // so the same file can be chosen again
  input.click();
}

function receive(files: FileList | null | undefined): void {
  for (const f of files ?? []) {
    if (f.type.startsWith('image/')) {
      if (phase === 'edit') void openCover(f);
    } else return void openSong(f);
  }
}

// ---------------------------------------------------------------- render

function dropResult(): void {
  video.removeAttribute('src');
  video.load();
  if (result) URL.revokeObjectURL(result.url);
  result = null;
}

const nice = (s: number) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`);

function fileName(): string {
  const { title, artist } = names();
  const base = [artist, title].filter(Boolean).join(' - ') || 'Song';
  // eslint-disable-next-line no-control-regex
  const safe = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150).trim();
  const look = style === format.styles[0] ? '' : ` ${style.label}`; // so that several styles of a song don't share a name
  return `${safe} (${format.file}${look}).mp4`;
}

async function render(): Promise<void> {
  if (phase !== 'edit' || !audio) return;
  const job = (renderJob = new AbortController());
  complain('');
  clearTimeout(later);
  player.pause();
  dropResult();
  if (searching) {
    // a cover arriving now would swap the picture in the middle of the video
    searchJob.abort();
    searching = false;
    searched = '';
    if (!ownCover) $('coverNote').textContent = '';
  }
  frameTime = 0;
  const bar = $<HTMLProgressElement>('bar');
  bar.value = 0;
  $('percent').textContent = 'Rendering 0%';
  $('left').textContent = 'Working out how long this takes…';
  $('keep').textContent = isPhone ? 'Keep this page open and the screen on.' : 'Keep this page open.';
  go('rendering');
  const seconds = player.duration;
  const started = performance.now();
  try {
    await refresh(); // whatever was typed last must be in the video
    if (!painter) throw new Error('No scene.');
    keepOnlyCurrent();
    if (await lowOnSpace(seconds, fps)) $('keep').textContent += ' Storage space is low, so this may not fit.';
    const file = await exportVideo(painter.scene, audio, fileName(), job.signal, (time, share) => {
      frameTime = time;
      paint();
      bar.value = share;
      $('percent').textContent = `Rendering ${Math.floor(share * 100)}%`;
      const spent = (performance.now() - started) / 1000;
      if (spent > 3 && share > 0) $('left').textContent = `About ${nice((spent / share) * (1 - share))} left`;
    });
    result = { file, url: URL.createObjectURL(file) };
    video.src = result.url;
    const link = $<HTMLAnchorElement>('download');
    link.href = result.url;
    link.download = file.name;
    $('fileInfo').textContent = `${(file.size / 1e6).toFixed(file.size < 1e7 ? 1 : 0)} MB: ${file.name}`;
    video.poster = canvas.toDataURL('image/jpeg', 0.85); // browsers show black until the video plays
    const shares = !!navigator.canShare?.({ files: [file] });
    $('share').hidden = !shares || file.size > shareLimit;
    $('tooBig').hidden = !shares || file.size <= shareLimit;
    go('done');
    say('Your video is ready.');
    $('doneTitle').focus({ preventScroll: true });
  } catch (e) {
    go('edit');
    if (e instanceof Cancelled) {
      say('Rendering cancelled.');
      return;
    }
    console.error(e);
    const name = e instanceof Error ? e.name : '';
    complain(
      name === 'QuotaExceededError'
        ? 'There isn’t enough free storage for this video. Free some space and try again.'
        : isPhone
          ? 'Rendering stopped. This can happen when the page goes to the background. Keep it open and try again.'
          : 'Rendering stopped unexpectedly. Try again, or use the latest Chrome, Edge or Safari.',
    );
  } finally {
    renderJob = null;
    paint();
  }
}

// Chrome, Edge and other Chromium browsers refuse to share more than 50 MB, but canShare() does not say so
const shareLimit = 'userAgentData' in navigator || /\bChrome\//.test(navigator.userAgent) ? 50 * 1024 * 1024 : Infinity;

async function share(): Promise<void> {
  if (!result) return;
  complain('');
  try {
    await navigator.share({ files: [result.file] });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return; // the user closed the sheet
    complain('Sharing didn’t work. Download the video, then share it from your gallery or files.');
  }
}

// ---------------------------------------------------------------- wiring

for (const f of FORMATS) {
  const label = document.createElement('label');
  label.className = 'format';
  label.dataset.id = f.id;
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'format', value: f.id, checked: f === format });
  const box = Object.assign(document.createElement('span'), { className: 'box' });
  const shape = document.createElement('i');
  const [w, h] = f.size.map((side) => side / Math.max(...f.size));
  shape.style.width = `calc(var(--icon) * ${w})`;
  shape.style.height = `calc(var(--icon) * ${h})`;
  box.append(shape, Object.assign(document.createElement('b'), { textContent: f.label }), ' ', Object.assign(document.createElement('small'), { textContent: f.hint }));
  input.addEventListener('change', () => {
    format = f;
    style = lastStyle();
    remember('format', f.id);
    listStyles();
    redraw();
  });
  label.append(input, box);
  $('formats').append(label);
}

function listStyles(): void {
  $('styles').replaceChildren(
    ...format.styles.map((s) => {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'style', value: s.id, checked: s === style });
      input.ariaLabel = s.label;
      input.addEventListener('change', () => {
        style = s;
        remember(`style-${format.id}`, s.id);
        redraw();
      });
      label.append(input, Object.assign(document.createElement('span'), { textContent: s.short ?? s.label }));
      return label;
    }),
  );
}
listStyles();

$('tap').addEventListener('click', async () => {
  if (phase === 'empty') return pick($('songFile'));
  if (!player.playing) return listen();
  player.pause();
  show();
});
player.onend = () => {
  show();
  paint();
};
$('choose').addEventListener('click', () => pick($('songFile')));
$('other').addEventListener('click', () => pick($('songFile')));
for (const id of ['changeCover', 'coverButton']) $(id).addEventListener('click', () => pick($('coverFile')));
$('resetCover').addEventListener('click', () => {
  ownCover = null;
  coverChanged('');
});
$<HTMLInputElement>('songFile').addEventListener('change', (e) => receive((e.target as HTMLInputElement).files));
$<HTMLInputElement>('coverFile').addEventListener('change', (e) => receive((e.target as HTMLInputElement).files));
for (const f of Object.values(fields)) {
  f.addEventListener('input', refreshSoon);
  f.addEventListener('change', () => {
    if (phase === 'edit' && !currentCover()) void lookForCover();
  });
}
// Enter goes to the next field and closes the keyboard after the last one, instead of starting to render
$('details').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
  e.preventDefault();
  const all = Object.values(fields);
  const next = all[all.indexOf(e.target) + 1];
  if (next) next.focus();
  else e.target.blur();
});
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  void render();
});
$('cancel').addEventListener('click', () => renderJob?.abort());
$('share').addEventListener('click', () => void share());
$('again').addEventListener('click', () => {
  complain('');
  dropResult();
  go('edit');
  paint();
  if (!currentCover() && !searched) void lookForCover(); // rendering had interrupted the search
});

// ---------------------------------------------------------------- phone layout

const tabs = { look: $('lookTab'), details: $('textTab') };
type Tab = keyof typeof tabs;

/** On phones one group of settings shows at a time. Larger screens show both and have no tabs. */
function openTab(which: Tab): void {
  for (const [id, tab] of Object.entries(tabs)) {
    const on = id === which;
    tab.ariaSelected = String(on);
    tab.tabIndex = on ? 0 : -1;
    $(id).classList.toggle('on', on);
  }
}
for (const [id, tab] of Object.entries(tabs)) {
  tab.addEventListener('click', () => openTab(id as Tab));
  tab.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const other: Tab = id === 'look' ? 'details' : 'look';
    openTab(other);
    tabs[other].focus();
  });
}

/**
 * While the on-screen keyboard is open, the page takes exactly the room above it and shows only preview and text fields.
 * Browsers differ in what they resize for the keyboard, so this compares with the tallest page seen at this width.
 */
const view = window.visualViewport;
let tallest = { width: innerWidth, height: innerHeight };
function fitKeyboard(): void {
  if (!view) return;
  if (tallest.width !== innerWidth) tallest = { width: innerWidth, height: innerHeight };
  tallest.height = Math.max(tallest.height, innerHeight);
  const field = document.activeElement instanceof HTMLInputElement && $('details').contains(document.activeElement);
  const open = field && view.scale < 1.05 && tallest.height - view.height > 120;
  const app = $('app');
  app.classList.toggle('typing', open);
  app.style.setProperty('--h', open ? `${view.height}px` : '100dvh');
  app.style.setProperty('--y', open ? `${view.offsetTop}px` : '0px');
}
view?.addEventListener('resize', fitKeyboard);
view?.addEventListener('scroll', fitKeyboard);
$('details').addEventListener('focusin', fitKeyboard);
$('details').addEventListener('focusout', () => setTimeout(fitKeyboard));

let dragDepth = 0;
const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', (e) => carriesFiles(e) && document.body.classList.toggle('dragging', ++dragDepth > 0));
addEventListener('dragleave', (e) => carriesFiles(e) && document.body.classList.toggle('dragging', --dragDepth > 0));
addEventListener('dragover', (e) => carriesFiles(e) && e.preventDefault());
addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  receive(e.dataTransfer?.files);
});
addEventListener('beforeunload', (e) => {
  if (phase === 'rendering') e.preventDefault();
});

shapeFrame(format.size[0] / format.size[1]);
show();
redraw();
loop();
void cleanUp();
const checked = pickFps().then((f) => {
  if (f) fps = f;
  else {
    canRender = false;
    go('empty');
    complain('This browser can’t make videos. Try the latest Chrome, Edge or Safari.');
  }
});
