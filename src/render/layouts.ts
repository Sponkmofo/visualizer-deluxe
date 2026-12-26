/** Where everything sits, in final-frame pixels. Lines of text are [x, baseline y, size, max width]; x is the middle when `center`. */
type Line = [number, number, number, number];
type Box = [x0: number, y0: number, x1: number, y1: number];

export interface Layout {
  /**
   * player: cover and controls on a gradient. full: the cover from edge to edge, melting into its own blur.
   * glass: the blurred cover behind ribbed glass. gallery: a framed print on a lit wall. record: a sleeve with its record.
   */
  kind: 'player' | 'full' | 'glass' | 'gallery' | 'record';
  W: number;
  H: number;
  K: number; // icon scale
  head?: { left: number; right: number; y: number; px: [number, number]; x: number; center: boolean; width: number; icons: boolean };
  art: [x: number, y: number, size: number];
  /** full: which way the cover melts, and from where to where. */
  melt?: { to: 'down' | 'right'; from: number; till: number };
  center?: boolean;
  title: Line;
  artist: Line;
  album?: Line;
  check?: [x: number, y: number];
  /** `beside`: the times sit left and right of the line instead of below it. */
  prog: { x0: number; x1: number; y: number; px: number; half: number; knob: number; beside?: boolean };
  ctrl?: { mid: number; y: number; skip: number; left: number; right: number };
  vol?: { x0: number; x1: number; y: number };
  card?: Box;
  viz?: Box;
}

interface Classic {
  W: number; H: number; M: number; HEAD: number; HEAD_PX: [number, number]; ART: [number, number, number];
  CX0: number; CX1: number; TITLE: [number, number]; ARTIST: [number, number]; CHECK_Y: number;
  PROG_Y: number; TIME_PX: number; CTRL_Y: number; VOL_Y: number | null; K: number; SKIP: number;
  CARD: Box; VIZ: Box;
}

/** The prototype's constants, as listed in DESIGN.md 7.1. */
function classic(c: Classic): Layout {
  const wide = c.CX1 - c.CX0;
  const beside = c.CHECK_Y < c.TITLE[0] + 20; // check mark level with the title: leave it room
  return {
    kind: 'player',
    W: c.W, H: c.H, K: c.K,
    head: { left: c.M, right: c.W - c.M, y: c.HEAD, px: c.HEAD_PX, x: c.W / 2, center: true, width: c.W - 2 * c.M - 160, icons: true },
    art: c.ART,
    title: [c.CX0, c.TITLE[0], c.TITLE[1], wide - (beside ? 90 : 0)],
    artist: [c.CX0, c.ARTIST[0], c.ARTIST[1], wide - 70 * c.K],
    check: [c.CX1 - 24 * c.K, c.CHECK_Y],
    prog: { x0: c.CX0, x1: c.CX1, y: c.PROG_Y, px: c.TIME_PX, half: 5 * c.K, knob: 12 * c.K },
    ctrl: { mid: (c.CX0 + c.CX1) / 2, y: c.CTRL_Y, skip: c.SKIP, left: c.CX0, right: c.CX1 },
    vol: c.VOL_Y === null ? undefined : { x0: c.CX0, x1: c.CX1, y: c.VOL_Y },
    card: c.CARD,
    viz: c.VIZ,
  };
}

/** Everything centred under the cover, as in the owner's fluted glass showcase. */
function glass(W: number, H: number, art: [number, number], title: [number, number], artist: [number, number], album: [number, number], bar: [y: number, half: number, px: number]): Layout {
  const [y, size] = art;
  const width = Math.min(1040, W - 140);
  return {
    kind: 'glass', W, H, K: 1, center: true,
    art: [(W - size) / 2, y, size],
    title: [W / 2, ...title, width], artist: [W / 2, ...artist, width], album: [W / 2, ...album, width],
    prog: { x0: W / 2 - bar[1], x1: W / 2 + bar[1], y: bar[0], px: bar[2], half: 2.5, knob: 0, beside: true },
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
  open: {
    kind: 'player', W: 1920, H: 1080, K: 1.25,
    head: { left: 0, right: 0, y: 478, px: [24, 36], x: 800, center: false, width: 1000, icons: false },
    art: [110, 110, 630],
    title: [800, 638, 116, 960], artist: [800, 722, 58, 900], check: [1780, 700],
    prog: { x0: 110, x1: 1810, y: 812, px: 30, half: 6.25, knob: 15 },
    ctrl: { mid: 960, y: 954, skip: 215, left: 520, right: 1400 },
    viz: [800, 110, 1810, 410],
  },
  gallery: {
    kind: 'gallery', W: 1920, H: 1080, K: 1,
    art: [190, 190, 640],
    title: [1080, 470, 112, 700], artist: [1080, 72, 44, 700], album: [1080, 0, 27, 700],
    prog: { x0: 1080, x1: 1780, y: 880, px: 24, half: 1.5, knob: 0 },
    viz: [1060, 600, 1800, 850],
  },
  record: {
    kind: 'record', W: 1080, H: 1080, K: 1,
    art: [64, 64, 580],
    album: [66, 728, 27, 940], title: [62, 820, 92, 956], artist: [66, 886, 46, 940],
    prog: { x0: 66, x1: 1014, y: 954, px: 27, half: 4, knob: 11 },
  },

  full3x4: {
    kind: 'full', W: 1080, H: 1440, K: 1.05, art: [0, 0, 1080], melt: { to: 'down', from: 660, till: 1070 },
    title: [80, 1034, 66, 820], artist: [80, 1090, 38, 820], check: [975, 1052],
    prog: { x0: 80, x1: 1000, y: 1148, px: 27, half: 5, knob: 12 },
    ctrl: { mid: 540, y: 1262, skip: 190, left: 80, right: 1000 },
    viz: [0, 1344, 1080, 1440],
  },
  fullTall: {
    kind: 'full', W: 1080, H: 1920, K: 1.3, art: [0, 0, 1080], melt: { to: 'down', from: 700, till: 1080 },
    title: [90, 1190, 78, 780], artist: [90, 1256, 44, 780], check: [959, 1208], album: [90, 1100, 30, 900],
    prog: { x0: 90, x1: 990, y: 1344, px: 30, half: 6, knob: 15 },
    ctrl: { mid: 540, y: 1492, skip: 205, left: 90, right: 990 },
    viz: [0, 1630, 1080, 1920],
  },
  fullSquare: {
    kind: 'full', W: 1080, H: 1080, K: 1, art: [0, 0, 1080], melt: { to: 'down', from: 440, till: 860 },
    title: [64, 830, 92, 952], artist: [68, 892, 44, 940],
    prog: { x0: 160, x1: 920, y: 944, px: 27, half: 4, knob: 11, beside: true },
    viz: [0, 976, 1080, 1080],
  },
  fullWide: {
    kind: 'full', W: 1920, H: 1080, K: 1.2, art: [0, 0, 1080], melt: { to: 'right', from: 640, till: 1070 },
    album: [1080, 318, 30, 700], title: [1076, 420, 92, 740], artist: [1080, 492, 48, 740],
    prog: { x0: 1080, x1: 1810, y: 576, px: 27, half: 5, knob: 13 },
    ctrl: { mid: 1445, y: 716, skip: 185, left: 1080, right: 1810 },
    viz: [1080, 850, 1810, 1080],
  },

  glass3x4: glass(1080, 1440, [130, 760], [1002, 68], [1064, 40], [1114, 27], [1238, 300, 27]),
  glassTall: glass(1080, 1920, [290, 820], [1246, 78], [1318, 46], [1376, 31], [1516, 320, 30]),
  glassSquare: glass(1080, 1080, [84, 570], [752, 66], [812, 38], [858, 26], [950, 280, 26]),
  glassWide: glass(1920, 1080, [96, 600], [800, 70], [856, 36], [902, 25], [962, 300, 25]),
} satisfies Record<string, Layout>;

/** The phone mock-up. Boxes are x0, y0, x1, y1. */
export const PHONE = {
  W: 1080,
  H: 1920,
  screen: [170, 153, 913, 1764] as Box,
  art: [209, 392, 662] as [x: number, y: number, size: number],
  /** With the cover from edge to edge: slightly wider than the screen, so that it reaches the title. */
  fullArt: [111, 153, 860] as [x: number, y: number, size: number],
  card: [195, 1556, 888, 1800] as Box,
  viz: [226, 1582, 857, 1722] as Box,
};

export type LayoutId = keyof typeof LAYOUTS;
/** What a scene is built from: a layout, or one of the phone mock-ups. */
export type LookId = LayoutId | 'phone' | 'phoneFull' | 'phoneGlass';

export interface Style {
  id: string;
  label: string;
  /** For the button, when the full name is too long for four in a row. */
  short?: string;
  look: LookId;
}

export interface Format {
  id: string;
  label: string;
  hint: string; // what it is for
  file: string; // used in file names
  size: [number, number];
  /** The first one is the default. */
  styles: Style[];
}

const others = (full: LookId, ribbed: LookId): Style[] => [
  { id: 'full', label: 'Full cover', look: full },
  { id: 'glass', label: 'Fluted glass', short: 'Glass', look: ribbed },
];

export const FORMATS: Format[] = [
  { id: '3x4', label: '3:4', hint: 'Feed', file: '3x4', size: [1080, 1440], styles: [{ id: 'player', label: 'Player', look: '3x4' }, ...others('full3x4', 'glass3x4')] },
  { id: '9x16', label: '9:16', hint: 'Shorts', file: '9x16', size: [1080, 1920], styles: [{ id: 'player', label: 'Player', look: 'vertical' }, ...others('fullTall', 'glassTall')] },
  { id: 'phone', label: '9:16', hint: 'Phone', file: '9x16 Phone', size: [1080, 1920], styles: [{ id: 'player', label: 'Player', look: 'phone' }, ...others('phoneFull', 'phoneGlass')] },
  { id: '1x1', label: '1:1', hint: 'Square', file: '1x1', size: [1080, 1080], styles: [{ id: 'record', label: 'Record', look: 'record' }, ...others('fullSquare', 'glassSquare')] },
  {
    id: '16x9', label: '16:9', hint: 'YouTube', file: '16x9', size: [1920, 1080],
    styles: [{ id: 'gallery', label: 'Gallery wall', short: 'Gallery', look: 'gallery' }, { id: 'open', label: 'Open spectrum', short: 'Spectrum', look: 'open' }, ...others('fullWide', 'glassWide')],
  },
];
