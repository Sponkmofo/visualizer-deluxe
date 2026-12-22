/** Where everything sits, in final-frame pixels. Lines are [x, baseline y, size, max width]. */
export interface Layout {
  W: number;
  H: number;
  K: number; // icon scale
  head: { left: number; right: number; y: number; px: [number, number]; x: number; align: 'center' | 'left'; width: number; icons: boolean };
  art: [x: number, y: number, size: number];
  title: [number, number, number, number];
  artist: [number, number, number, number];
  check: [x: number, y: number] | null;
  prog: { x0: number; x1: number; y: number; px: number };
  ctrl: { mid: number; y: number; skip: number; left: number; right: number };
  vol: { x0: number; x1: number; y: number } | null;
  card: [number, number, number, number] | null;
  viz: [number, number, number, number];
  /** Leaves this x-range free in the middle of the spectrum. */
  vizGap?: [number, number];
}

interface Classic {
  W: number; H: number; M: number; HEAD: number; HEAD_PX: [number, number]; ART: [number, number, number];
  CX0: number; CX1: number; TITLE: [number, number]; ARTIST: [number, number]; CHECK_Y: number;
  PROG_Y: number; TIME_PX: number; CTRL_Y: number; VOL_Y: number | null; K: number; SKIP: number;
  CARD: [number, number, number, number]; VIZ: [number, number, number, number];
}

/** The prototype's constants, as listed in DESIGN.md 7.1. */
function classic(c: Classic): Layout {
  const wide = c.CX1 - c.CX0;
  const beside = c.CHECK_Y < c.TITLE[0] + 20; // check mark level with the title: leave it room
  return {
    W: c.W, H: c.H, K: c.K,
    head: { left: c.M, right: c.W - c.M, y: c.HEAD, px: c.HEAD_PX, x: c.W / 2, align: 'center', width: c.W - 2 * c.M - 160, icons: true },
    art: c.ART,
    title: [c.CX0, c.TITLE[0], c.TITLE[1], wide - (beside ? 90 : 0)],
    artist: [c.CX0, c.ARTIST[0], c.ARTIST[1], wide - 70 * c.K],
    check: [c.CX1 - 24 * c.K, c.CHECK_Y],
    prog: { x0: c.CX0, x1: c.CX1, y: c.PROG_Y, px: c.TIME_PX },
    ctrl: { mid: (c.CX0 + c.CX1) / 2, y: c.CTRL_Y, skip: c.SKIP, left: c.CX0, right: c.CX1 },
    vol: c.VOL_Y === null ? null : { x0: c.CX0, x1: c.CX1, y: c.VOL_Y },
    card: c.CARD,
    viz: c.VIZ,
  };
}

export const LAYOUTS = {
  '3x4': classic({
    W: 1080, H: 1440, M: 100, HEAD: 74, HEAD_PX: [20, 30], ART: [178, 126, 724], CX0: 100, CX1: 980,
    TITLE: [928, 56], ARTIST: [976, 35], CHECK_Y: 940, PROG_Y: 1032, TIME_PX: 27,
    CTRL_Y: 1138, VOL_Y: null, K: 1.1, SKIP: 190, CARD: [64, 1240, 1016, 1500], VIZ: [104, 1264, 976, 1410],
  }),
  vertical: classic({
    W: 1080, H: 1920, M: 100, HEAD: 100, HEAD_PX: [22, 34], ART: [100, 176, 880], CX0: 100, CX1: 980,
    TITLE: [1154, 64], ARTIST: [1212, 40], CHECK_Y: 1170, PROG_Y: 1294, TIME_PX: 30,
    CTRL_Y: 1436, VOL_Y: 1566, K: 1.3, SKIP: 205, CARD: [64, 1640, 1016, 1980], VIZ: [104, 1676, 976, 1880],
  }),
  square: classic({
    W: 1080, H: 1080, M: 64, HEAD: 88, HEAD_PX: [20, 29], ART: [64, 152, 484], CX0: 596, CX1: 1016,
    TITLE: [222, 54], ARTIST: [274, 34], CHECK_Y: 263, PROG_Y: 372, TIME_PX: 26,
    CTRL_Y: 496, VOL_Y: 612, K: 1.0, SKIP: 108, CARD: [64, 688, 1016, 1016], VIZ: [96, 722, 984, 984],
  }),

  // 16:9 proposals, waiting for the owner's choice (DESIGN.md 7.6)
  wideA: {
    W: 1920, H: 1080, K: 1.35,
    head: { left: 110, right: 1810, y: 108, px: [22, 34], x: 960, align: 'center', width: 1300, icons: true },
    art: [110, 200, 740],
    title: [930, 284, 84, 790], artist: [930, 352, 48, 780], check: [1778, 298],
    prog: { x0: 930, x1: 1810, y: 436, px: 30 },
    ctrl: { mid: 1370, y: 572, skip: 215, left: 930, right: 1810 },
    vol: { x0: 930, x1: 1810, y: 688 },
    card: [930, 744, 1810, 940], viz: [964, 768, 1776, 916],
  },
  wideB: {
    W: 1920, H: 1080, K: 1.25,
    head: { left: 0, right: 0, y: 478, px: [24, 36], x: 800, align: 'left', width: 1000, icons: false },
    art: [110, 110, 630],
    title: [800, 638, 116, 1010], artist: [800, 722, 58, 900], check: [1780, 700],
    prog: { x0: 110, x1: 1810, y: 812, px: 30 },
    ctrl: { mid: 960, y: 954, skip: 215, left: 520, right: 1400 },
    vol: null,
    card: null, viz: [800, 110, 1810, 410],
  },
  wideC: {
    W: 1920, H: 1080, K: 1.15,
    head: { left: 110, right: 1810, y: 76, px: [20, 31], x: 960, align: 'center', width: 1300, icons: true },
    art: [634, 134, 652],
    title: [110, 976, 54, 480], artist: [110, 1024, 34, 480], check: null,
    prog: { x0: 110, x1: 1810, y: 846, px: 27 },
    ctrl: { mid: 960, y: 972, skip: 170, left: 650, right: 1270 },
    vol: { x0: 1400, x1: 1810, y: 972 },
    card: null, viz: [110, 320, 1810, 786], vizGap: [600, 1320],
  },
} satisfies Record<string, Layout>;

/** The phone mock-up. Boxes are x0, y0, x1, y1. */
export const PHONE = {
  W: 1080,
  H: 1920,
  screen: [170, 153, 913, 1764] as [number, number, number, number],
  art: [209, 392, 662] as [x: number, y: number, size: number],
  card: [195, 1556, 888, 1800] as [number, number, number, number],
  viz: [226, 1582, 857, 1722] as [number, number, number, number],
};

export type LayoutId = keyof typeof LAYOUTS;

export interface Format {
  id: string;
  layout: LayoutId | 'phone';
  label: string;
  hint: string; // what it is for
  file: string; // used in file names
  size: [number, number];
}

export const FORMATS: Format[] = [
  { id: '3x4', layout: '3x4', label: '3:4', hint: 'Feed', file: '3x4', size: [1080, 1440] },
  { id: '9x16', layout: 'vertical', label: '9:16', hint: 'Shorts', file: '9x16', size: [1080, 1920] },
  { id: 'phone', layout: 'phone', label: '9:16', hint: 'Phone', file: '9x16 Phone', size: [1080, 1920] },
  { id: '1x1', layout: 'square', label: '1:1', hint: 'Square', file: '1x1', size: [1080, 1080] },
];
