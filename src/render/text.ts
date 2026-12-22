import '../fonts.css';

export type Weight = 400 | 500 | 600 | 700;

const CJK = /[\u2e80-\u303f\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u1100-\u11ff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{323af}]/u;
const CJK_RUNS = new RegExp(`${CJK.source}+`, 'gu');
const CJK_SCALE = 0.94; // these letters fill more of their height than Inter's

const NOTO = {
  jp: { family: 'Noto Sans JP Variable', css: () => import('@fontsource-variable/noto-sans-jp/index.css') },
  kr: { family: 'Noto Sans KR Variable', css: () => import('@fontsource-variable/noto-sans-kr/index.css') },
  sc: { family: 'Noto Sans SC Variable', css: () => import('@fontsource-variable/noto-sans-sc/index.css') },
};

/** Which East Asian fonts a text needs, in order of preference. */
function notoFor(text: string): (keyof typeof NOTO)[] {
  if (!CJK.test(text)) return [];
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return ['kr', 'jp'];
  if (/[\u3041-\u30ff]/.test(text)) return ['jp'];
  return ['jp', 'sc']; // only Han characters: Japanese shapes first, Chinese fills the gaps
}

/** Loads every font file these texts need. East Asian fonts are only fetched when a name uses them. */
export async function loadFonts(texts: string[]): Promise<void> {
  const all = texts.join('');
  const jobs: Promise<unknown>[] = [400, 500, 600, 700].map((w) => document.fonts.load(`${w} 40px Inter`, 'Ag'));
  await Promise.all(
    notoFor(all).map(async (k) => {
      await NOTO[k].css();
      const letters = (all.match(CJK_RUNS) ?? []).join('');
      for (const w of [400, 600, 700]) jobs.push(document.fonts.load(`${w} 40px "${NOTO[k].family}"`, letters));
    }),
  );
  // a missing fallback font must not block the video
  await Promise.allSettled(jobs);
}

function runs(text: string): { text: string; cjk: boolean }[] {
  const out: { text: string; cjk: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(CJK_RUNS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), cjk: false });
    out.push({ text: m[0], cjk: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), cjk: false });
  return out;
}

function setFont(ctx: CanvasRenderingContext2D, weight: Weight, px: number, cjk: string[] | null): void {
  const size = cjk ? px * CJK_SCALE : px;
  const names = cjk ? [...cjk.map((f) => `"${f}"`), 'Inter'] : ['Inter'];
  ctx.font = `${weight} ${size}px ${names.join(', ')}, system-ui, sans-serif`;
}

/** Draws from a left edge on a baseline and returns the advance width; `draw: false` only measures. */
export function putText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, weight: Weight, px: number, draw = true): number {
  ctx.fontKerning = 'normal';
  if ('textRendering' in ctx) ctx.textRendering = 'geometricPrecision';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const noto = notoFor(text).map((k) => NOTO[k].family);
  let w = 0;
  for (const r of runs(text)) {
    setFont(ctx, weight, px, r.cjk ? noto : null);
    if (draw) ctx.fillText(r.text, x + w, y);
    w += ctx.measureText(r.text).width;
  }
  return w;
}

export const textWidth = (ctx: CanvasRenderingContext2D, text: string, weight: Weight, px: number): number => putText(ctx, text, 0, 0, weight, px, false);
