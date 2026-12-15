// The pen strokes of the front page's title, in the order a hand writes them,
// in a 362 x 154 box: baseline y=100, x-height y=52, ascender y=0, descender
// y=152. Each has its own pressure over its length; site/title/figure.ts writes them.
export type P = readonly [number, number];
export interface PenStroke {
  readonly points: readonly P[];
  /** Pressure keyframes [at, amount] from the stroke's start (0) to its end (1). */
  readonly pressure: readonly (readonly [number, number])[];
}

const [A_DX, P1_DX, P2_DX, L_DX, E_DX] = [8, 12, 21, 27, 36];

const SWELL = [[0, 0.45], [0.25, 1], [0.75, 0.9], [1, 0.55]] as const;
const DOWN = [[0, 0.6], [0.2, 1], [0.85, 0.85], [1, 0.3]] as const;
const TAIL = [[0, 0.55], [0.3, 1], [0.75, 0.7], [1, 0.15]] as const;

/** The first p: a hooked entry and a stem that curves and thins into its descender, then the bowl. */
const P_FIRST: readonly PenStroke[] = [
  { points: [[0, 64], [6, 54], [11, 56], [12, 76], [11, 108], [8, 134], [2, 152]], pressure: TAIL },
  { points: [[12, 74], [20, 58], [34, 51], [47, 58], [50, 78], [41, 96], [25, 101], [13, 94]], pressure: SWELL },
];
/** The second p, as a hand writes a letter again: a tighter hook, a stem whose descender sweeps further left, a narrower bowl that closes lower. */
const P_SECOND: readonly PenStroke[] = [
  { points: [[3, 59], [9, 53], [13, 58], [13, 80], [10, 112], [4, 133], [-4, 146]], pressure: TAIL },
  { points: [[13, 78], [19, 61], [31, 52], [43, 56], [47, 75], [41, 94], [27, 101], [14, 97]], pressure: [[0, 0.5], [0.3, 1], [0.7, 0.85], [1, 0.5]] },
];

/** Move a letter's strokes right by `dx`: the letters' spacing (kerning) lives here, not in their points. */
const shift = (dx: number, strokes: readonly PenStroke[]): PenStroke[] => strokes.map((s) => ({ ...s, points: s.points.map(([x, y]): P => [x + dx, y]) }));

export const STROKES: readonly PenStroke[] = [
  // d: the bowl, then the stem from the top, down and out
  { points: [[60, 60], [45, 51], [26, 56], [14, 74], [16, 93], [31, 101], [49, 94], [59, 76]], pressure: SWELL },
  { points: [[70, 2], [67, 38], [63, 78], [64, 95], [72, 101], [84, 95]], pressure: DOWN },
  // a: the bowl, then its stem with an exit flick
  ...shift(A_DX, [
    { points: [[124, 60], [109, 51], [91, 56], [81, 74], [83, 93], [97, 101], [113, 94], [122, 76]], pressure: SWELL },
    { points: [[126, 52], [125, 78], [125, 95], [132, 101], [143, 95]], pressure: DOWN },
  ]),
  ...shift(146 + P1_DX, P_FIRST),
  ...shift(202 + P2_DX, P_SECOND),
  // l: one looped stroke up and back down, out to the e
  ...shift(L_DX, [{ points: [[256, 94], [266, 72], [274, 44], [277, 14], [270, 2], [262, 12], [260, 42], [260, 78], [263, 96], [273, 101], [284, 94]], pressure: SWELL }]),
  // e: the eye from the left, round and out
  ...shift(E_DX, [{ points: [[286, 80], [302, 77], [313, 67], [309, 54], [296, 51], [285, 62], [283, 82], [292, 98], [309, 101], [322, 91]], pressure: TAIL }]),
];
