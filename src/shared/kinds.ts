// Kinds of picture. A kind names the paint layers the person can brush, how
// the page previews them, and the guidance the agent gets. Maps are the first
// kind, not the only one: "picture" is the generic kind with plain layers.
// The starter figure for each kind lives in src/kinds/<id>/.

export type LayerDef = {
  id: string;
  label: string;
  hint?: string;
  /** The preview color of paint on this layer, as the page draws it. */
  color: string;
  /** An area layer is filled shapes (land); a line layer is strokes (rivers). */
  mode: "area" | "line";
  /** The default brush diameter, in work units. */
  size: number;
};

export type Kind = {
  id: string;
  title: string;
  /** What the base under all paint is (the map's ocean), and its preview color. */
  base: { label: string; color: string };
  layers: LayerDef[];
  /** Default canvas size for a new work. */
  size: [number, number];
  /** For the agent: what the paint means in this kind, read with the work. */
  guidance: string;
};

export const KINDS: Readonly<Record<string, Kind>> = {
  map: {
    id: "map",
    title: "Fantasy map",
    base: { label: "ocean", color: "#9fc3d6" },
    layers: [
      { id: "land", label: "Land", color: "#e6d6a8", mode: "area", size: 60 },
      { id: "mountains", label: "Mountains", color: "#a08a6a", mode: "area", size: 36 },
      { id: "water", label: "Water", color: "#7fb0cc", mode: "area", size: 40 },
      { id: "rivers", label: "Rivers", color: "#3f7fae", mode: "line", size: 6 },
      { id: "shapes", label: "Shapes", color: "#d86a48", mode: "area", size: 32, hint: "Dab or block in a shape, then say what it is, like a building or a garden." },
      { id: "lines", label: "Lines", color: "#7042a0", mode: "line", size: 6, hint: "Trace a line, then say what it means, like a path or a fence." },
    ],
    size: [1200, 860],
    guidance: [
      "A request that describes a map is enough to start from in words alone. For a broad idea, prepare a canvas and palette for the person to direct next; one that describes nothing (a blank start) gets nothing drawn. When the person paints, the paint is rough intent, not exact edges: land on the ocean base, then mountains, inland water and rivers.",
      "Interpret it like a mapmaker: coastlines can be roughened, rivers should run downhill to water, ranges can follow the painted mass.",
      "Shapes and lines are open-ended. Use the words and pointing around each mark to interpret it. One line might be a path and the next a fence. A shape might locate a building or show its footprint. The colors identify the brushes. If the meaning is unclear, ask what the mark represents before adding features.",
      "Labels are names to letter on the map; a label with an area names that region.",
      "A large map the person zooms into: draw its terrain in dapple regions with cull boxes, and keep marks inside a coast by testing points against it, not by a d.clip or d.mask around all of the terrain (measured: such a clip made each frame of a pan five times slower).",
    ].join(" "),
  },
  picture: {
    id: "picture",
    title: "Picture",
    base: { label: "background", color: "#f4f1ea" },
    layers: [
      { id: "shapes", label: "Shapes", color: "#c9c2b4", mode: "area", size: 40 },
      { id: "lines", label: "Lines", color: "#3a3631", mode: "line", size: 4 },
    ],
    size: [1000, 750],
    guidance: "A request that describes something is enough to start from in words alone. For a broad idea, prepare a canvas and palette for the person to direct next; one that describes nothing (a blank start) gets nothing drawn. When the person paints, the paint is rough blocking-in: shapes for masses, lines for edges or motion; the messages say what they are.",
  },
};

export function kindOf(id: string): Kind {
  const k = KINDS[id];
  if (k === undefined) throw new Error(`unknown kind "${id}" (known: ${Object.keys(KINDS).join(", ")})`);
  return k;
}
