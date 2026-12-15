// The codapple page's title: "codapple" written a stroke at a time, each
// letter one step further through an editing session than the one before.
// c is the person's rough paint, o has a pencil
// sketch over the paint, d is pencil alone, a is inked, and the letters of
// "pple" are painted in marker, gouache, acrylic and at last oil, the way
// dapple's own title is (its strokes are dapple-strokes-tea.ts, copied from
// dapple's site/title). `codapple dev site-title` builds site/title.js and
// site/title.png from it.
import type { AcceptsDecl, Drawing, Msg, RootDrawing, Style, UpdateTools, DrawTools } from "@ianb/dapple";
import { STROKES as DAPPLE, type P, type PenStroke } from "./dapple-strokes-tea.js";

const CO = 122;
export const size = { width: 366 + CO + 12, height: 178 };
export const accepts = { time: "always" } as const satisfies AcceptsDecl;

const SWELL = [[0, 0.45], [0.25, 1], [0.75, 0.9], [1, 0.55]] as const;
const C: PenStroke = { points: [[62, 64], [49, 52], [30, 56], [17, 74], [19, 93], [34, 101], [51, 97], [62, 87]], pressure: SWELL };
const O: PenStroke = { points: [[102, 52], [86, 58], [78, 76], [84, 95], [100, 101], [116, 94], [122, 76], [116, 58], [100, 52]], pressure: SWELL };

const ORIGIN: P = [4, 12];
const PAPER = "#f6efe0";
const ROUGH = "#d8c493";
const PENCIL = "#4a4640";
const INK = "#263047";
const PAINT = "#b0563a";

type Look = (gesture: NonNullable<Style["gesture"]>) => Style[];
const rough: Style = { stroke: ROUGH, strokeWidth: 17, strokeLinecap: "round", strokeLinejoin: "round" };
/** How each letter is drawn, in the word's order: the same stroke may be laid more than once. */
const LOOKS: Look[] = [
  () => [rough],
  (gesture) => [rough, { brush: "pencil", stroke: PENCIL, strokeWidth: 3, gesture }],
  (gesture) => [{ brush: "pencil", stroke: PENCIL, strokeWidth: 4, gesture }],
  (gesture) => [{ brush: "ink", stroke: INK, strokeWidth: 6, gesture }],
  (gesture) => [{ brush: "marker", stroke: PAINT, strokeWidth: 11, gesture }],
  (gesture) => [{ brush: "gouache", stroke: PAINT, strokeWidth: 11, gesture }],
  (gesture) => [{ brush: "acrylic", stroke: PAINT, strokeWidth: 11, gesture }],
  (gesture) => [{ brush: "oil", stroke: PAINT, strokeWidth: 11, gesture }],
];

interface Written { readonly stroke: PenStroke; readonly letter: number }
const LETTER_OF_DAPPLE = [2, 2, 3, 3, 4, 4, 5, 5, 6, 7];
const WORD: Written[] = [
  { stroke: C, letter: 0 },
  { stroke: O, letter: 1 },
  ...DAPPLE.map((s, i): Written => ({ stroke: { ...s, points: s.points.map(([x, y]): P => [x + CO, y]) }, letter: LETTER_OF_DAPPLE[i] ?? 7 })),
];

const segLength = (a: P, b: P): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
function pathLength(ps: readonly P[]): number {
  let sum = 0;
  for (const [i, p] of ps.entries()) sum += segLength(ps[i - 1] ?? p, p);
  return sum;
}

interface Timed extends Written { readonly length: number; readonly start: number; readonly duration: number }
const PAUSES = [0.12, 0.06, 0.15, 0.05, 0.1, 0.07, 0.13, 0.08, 0.09, 0.11];
function schedule(): Timed[] {
  const out: Timed[] = [];
  let clock = 0.05;
  for (const [i, w] of WORD.entries()) {
    const length = pathLength(w.stroke.points);
    const duration = 0.06 + length / 760;
    out.push({ ...w, length, start: clock, duration });
    clock += duration + (PAUSES[i % PAUSES.length] ?? 0.1);
  }
  return out;
}
const TIMED = schedule();
const last = TIMED.at(-1);
export const DONE = last === undefined ? 0 : last.start + last.duration;

const pen = (u: number): number => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u));

function upTo(ps: readonly P[], len: number): P[] {
  const out: P[] = [];
  let left = len;
  for (const [i, p] of ps.entries()) {
    const prev = ps[i - 1];
    const seg = prev === undefined ? 0 : segLength(prev, p);
    if (prev === undefined || left >= seg) {
      out.push(p);
      left -= seg;
      continue;
    }
    out.push([prev[0] + (p[0] - prev[0]) * (left / seg), prev[1] + (p[1] - prev[1]) * (left / seg)]);
    break;
  }
  return out;
}

function pressureUpTo(keys: PenStroke["pressure"], f: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [i, [at, amount]] of keys.entries()) {
    if (at <= f) {
      out.push([at / f, amount]);
      continue;
    }
    const [at0, amount0] = keys[i - 1] ?? [0, amount];
    out.push([1, amount0 + ((amount - amount0) * (f - at0)) / (at - at0)]);
    break;
  }
  return out;
}

interface Model { t: number }
export function init(_u: UpdateTools<typeof accepts>): Model {
  return { t: 0 };
}
export function update(model: Model, msg: Msg<typeof accepts>): Model {
  if (msg.type !== "tick" || model.t >= DONE) return model;
  return { t: Math.min(msg.t, DONE) };
}

export function draw(d: DrawTools, model: Model): RootDrawing {
  const at = (q: P): P => [ORIGIN[0] + q[0], ORIGIN[1] + q[1]];
  const written = (): Drawing =>
    TIMED.map((s, i) => {
      const u = Math.max(0, Math.min(1, (model.t - s.start) / s.duration));
      const f = pen(u);
      const shown = upTo(s.stroke.points, f * s.length);
      if (f <= 0 || shown.length < 2) return null;
      const gesture = { seed: i + 1, pressure: pressureUpTo(s.stroke.pressure, f) };
      const look = LOOKS[s.letter] ?? LOOKS[7]!;
      return look(gesture).map((style) => d.curve(shown.map(at), false, style));
    });
  const word = model.t >= DONE ? d.use(d.symbol({ key: "word", width: d.width, height: d.height }, () => written()), 0, 0) : written();
  return [d.background(PAPER), d.group({ effects: { paper: 0.2 } }, word)];
}
