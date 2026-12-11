// The map's starter sketch: draws the person's rough strokes and names as
// they are, until the agent makes the real picture. The person's paint is not a
// saved layer: strokes and labels arrive in messages, and the agent copies what
// it keeps into this file's data (`codapple strokes <thread>` prints a
// thread's strokes ready to paste), then rewrites the drawing.
import type { DeepReadonly, Drawing, Msg, RootDrawing, Style, Util, View } from "@ianb/dapple";

type Vec2 = [number, number];
type Stroke = { size: number; points: Vec2[]; erase?: boolean };
type Label = { text: string; at: Vec2 };

const WORK = { width: 1200, height: 860 };
/** The person's strokes by layer, copied in from their messages. */
const LAYERS: Record<string, Stroke[]> = {};
/** Names to letter on the picture, from their label marks. */
const LABELS: Label[] = [];

export const canvas = { width: WORK.width, height: WORK.height };

export type Model = Record<string, never>;

export function init(_u: Util): Model {
  return {};
}

export function update(model: DeepReadonly<Model>, msg: Msg, _u: Util): DeepReadonly<Model> {
  switch (msg.type) {
    case "tick":
    case "pointer":
    case "key":
    case "wheel":
    case "pinch":
    case "param":
    case "trigger":
    case "html":
      return model;
  }
}

const OCEAN = "#9fc3d6";
// Each layer's color. Layers draw in ORDER; an erasing stroke cuts what came before it on its own layer only.
const LOOK: Record<string, { color: string }> = {
  land: { color: "#e6d6a8" },
  mountains: { color: "#a08a6a" },
  water: { color: "#7fb0cc" },
  rivers: { color: "#3f7fae" },
};
const ORDER = ["land", "water", "mountains", "rivers"];

function stroke(v: View, s: Stroke, color: string): Drawing {
  const erase = s.erase === true;
  const [first] = s.points;
  if (s.points.length < 2 && first !== undefined) return v.circle(first[0], first[1], s.size / 2, { fill: color, erase });
  const style: Style = { stroke: color, weight: s.size, cap: "round", join: "round", erase };
  return v.curve(s.points, false, style);
}

export function draw(v: View, _model: DeepReadonly<Model>): RootDrawing {
  // Each layer is a group, so its erasing strokes cut only that layer's paint.
  const layers: Drawing[] = ORDER.flatMap((id) => {
    const look = LOOK[id];
    const strokes = LAYERS[id] ?? [];
    return look === undefined || strokes.length === 0 ? [] : [v.group({ name: id }, strokes.map((s) => stroke(v, s, look.color)))];
  });
  const labels = LABELS.map((l) =>
    v.text(l.text, { x: l.at[0], y: l.at[1] }, { size: 18, fill: "#2b2620", align: "center", valign: "middle", halo: "#f3ead3" }),
  );
  return [v.background(OCEAN), ...layers, ...labels];
}
