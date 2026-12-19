// The map's starter figure: draws the person's rough strokes and names as
// they are, until the agent makes the real picture. The person's paint is not a
// saved layer: strokes and labels arrive in messages, and the agent copies what
// it keeps into this file's data (`codapple strokes <thread>` prints a
// thread's strokes ready to paste), then rewrites the drawing.
import type { Drawing, DrawTools, RootDrawing, Style } from "@ianb/dapple";

type Vec2 = [number, number];
type Stroke = { size: number; points: Vec2[]; erase?: boolean };
type Label = { text: string; at: Vec2 };

const WORK = { width: 1200, height: 860 };
/** The person's strokes by layer, copied in from their messages. */
const LAYERS: Record<string, Stroke[]> = {};
/** Names to letter on the picture, from their label marks. */
const LABELS: Label[] = [];

export const size = WORK;
export const accepts = {};

const OCEAN = "#9fc3d6";
// Each layer's color. Layers draw in ORDER; an erasing stroke cuts what came before it on its own layer only.
const LOOK: Record<string, { color: string }> = {
  land: { color: "#e6d6a8" },
  mountains: { color: "#a08a6a" },
  water: { color: "#7fb0cc" },
  rivers: { color: "#3f7fae" },
  shapes: { color: "#d86a48" },
  lines: { color: "#7042a0" },
};
const ORDER = ["land", "water", "mountains", "rivers", "shapes", "lines"];

function stroke(d: DrawTools, s: Stroke, color: string): Drawing {
  const erase = s.erase === true;
  const [first] = s.points;
  if (s.points.length < 2 && first !== undefined) return d.circle(first[0], first[1], s.size / 2, { fill: color, erase });
  const style: Style = { stroke: color, strokeWidth: s.size, strokeLinecap: "round", strokeLinejoin: "round", erase };
  return d.curve(s.points, false, style);
}

export function draw(d: DrawTools): RootDrawing {
  // Each layer is a group, so its erasing strokes cut only that layer's paint.
  const layers: Drawing[] = ORDER.flatMap((id) => {
    const look = LOOK[id];
    const strokes = LAYERS[id] ?? [];
    return look === undefined || strokes.length === 0 ? [] : [d.group({ name: id, isolate: true }, strokes.map((s) => stroke(d, s, look.color)))];
  });
  const labels = LABELS.map((l) =>
    d.text(l.text, { x: l.at[0], y: l.at[1] }, { fontSize: 18, fill: "#2b2620", align: "center", valign: "middle", halo: "#f3ead3" }),
  );
  return [d.background(OCEAN), ...layers, ...labels];
}
