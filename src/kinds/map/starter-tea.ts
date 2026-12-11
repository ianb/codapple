// The map's starter sketch: a plain base renderer for the person's paint.
// The agent rewrites this file to draw the map the conversation asks for; it
// reads the paint from ./paint-tea.js, which codapple regenerates on every
// paint save (never edit that file).
import type { DeepReadonly, Drawing, Msg, RootDrawing, Style, Util, View } from "@ianb/dapple";
import { LABELS, LAYERS, WORK } from "./paint-tea.js";
import type { Stroke } from "./paint-tea.js";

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
      return model;
  }
}

const OCEAN = "#9fc3d6";
// Each layer's color, and what erasing on it reveals (the layer beneath).
const LOOK: Record<string, { color: string; under: string }> = {
  land: { color: "#e6d6a8", under: OCEAN },
  mountains: { color: "#a08a6a", under: "#e6d6a8" },
  water: { color: "#7fb0cc", under: "#e6d6a8" },
  rivers: { color: "#3f7fae", under: "#e6d6a8" },
};
const ORDER = ["land", "water", "mountains", "rivers"];

function stroke(v: View, s: Stroke, color: string): Drawing {
  const style: Style = { stroke: color, weight: s.size, cap: "round", join: "round" };
  const [first] = s.points;
  if (s.points.length < 2 && first !== undefined) return v.circle(first[0], first[1], s.size / 2, { fill: color });
  return v.curve(s.points, false, style);
}

export function draw(v: View, _model: DeepReadonly<Model>): RootDrawing {
  const layers: Drawing[] = ORDER.flatMap((id) => {
    const look = LOOK[id];
    const strokes = LAYERS[id] ?? [];
    return look === undefined ? [] : strokes.map((s) => stroke(v, s, s.erase === true ? look.under : look.color));
  });
  const labels = LABELS.map((l) =>
    v.text(l.text, { x: l.at[0], y: l.at[1] }, { size: 18, fill: "#2b2620", align: "center", valign: "middle", halo: "#f3ead3" }),
  );
  return [v.background(OCEAN), ...layers, ...labels];
}
