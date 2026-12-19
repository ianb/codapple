// What the agent sees when it renders with marks: the work's own figure with
// a thread's marks drawn over it, numbered as the page numbers them (red for
// the person's, blue for the agent's); their strokes as translucent bands and
// their labels as tags. Made as a temporary wrapper figure beside the work's
// figure, so dapple renders both in one snapshot.
import { markNumbers } from "../shared/journal.js";
import type { Mark, MessageEntry, SeenView, Shape, Thread, Vec2 } from "../shared/journal.js";
import { viewParam } from "../shared/journal.js";
import type { Kind } from "../shared/kinds.js";

type Shown = { mark: Mark; n: number; color: string };

export function shownMarks(t: Thread): Shown[] {
  const numbers = markNumbers(t.messages);
  return t.messages.flatMap((m: MessageEntry) => m.marks.map((mark) => ({ mark, n: numbers.get(mark.id) ?? 0, color: m.by === "agent" ? "#1c7ed6" : "#d6336c" })));
}

/** A shape in a view's screen pixels, for drawing over a render of that view. */
export function onScreen(shape: Shape, v: SeenView): Shape {
  const p = ([x, y]: Vec2): Vec2 => [(x - v.x) * v.scale, (y - v.y) * v.scale];
  switch (shape.kind) {
    case "image": return shape;
    case "point":
    case "label":
      return { ...shape, at: p(shape.at) };
    case "path":
    case "area":
      return { ...shape, points: shape.points.map(p) };
    case "paint":
      return { ...shape, points: shape.points.map(p), size: shape.size * v.scale };
    case "arrow":
      return { ...shape, from: p(shape.from), to: p(shape.to) };
  }
}

/**
 * The wrapper figure's source: the work's figure, with marks over it, or at a
 * view (its canvas the view's size, its \`view\` param set), or both.
 */
export function overlayFigure(opts: { marks: Shown[]; kind: Kind; view?: SeenView }): string {
  const v = opts.view;
  const marks = opts.marks.filter(s => s.mark.shape.kind !== "image").map((s) => ({ shape: v === undefined ? s.mark.shape : onScreen(s.mark.shape, v), n: s.n, color: s.color }));
  const viewed = v === undefined ? "" : `
export const size = { width: ${Math.round(v.width)}, height: ${Math.round(v.height)} };
export const accepts = { ...base.accepts, params: { ...base.accepts.params,
  view: { ...base.accepts.params.view, default: ${JSON.stringify(viewParam(v))} } } } as const;`;
  return `// Temporary figure for one marked or zoomed snapshot.
import type { Drawing, RootDrawing, DrawTools } from "@ianb/dapple";
import * as base from "./codapple-base-tea.js";
export * from "./codapple-base-tea.js";
${viewed}

type Vec2 = [number, number];
type Shape = { kind: "point"; at: Vec2 } | { kind: "path"; points: Vec2[] } | { kind: "area"; points: Vec2[] } | { kind: "arrow"; from: Vec2; to: Vec2 } | { kind: "paint"; layer: string; size: number; points: Vec2[]; erase?: boolean } | { kind: "label"; at: Vec2; text: string };
/** Each paint layer's color: a stroke shows in its layer's color, so "mountains here" reads as mountains. */
const LAYER_COLORS: Record<string, string> = ${JSON.stringify(Object.fromEntries(opts.kind.layers.map((l) => [l.id, l.color])))};
const MARKS: { shape: Shape; n: number; color: string }[] = ${JSON.stringify(marks)};

function badge(d: DrawTools, at: Vec2, n: number, color: string): Drawing[] {
  return [
    d.circle(at[0], at[1], 11, { fill: color, stroke: "#ffffff", strokeWidth: 2 }),
    d.text(String(n), { x: at[0], y: at[1] }, { fontSize: 13, fill: "#ffffff", align: "center", valign: "middle", fontWeight: "bold" }),
  ];
}

function mark(d: DrawTools, m: (typeof MARKS)[number]): Drawing[] {
  const line = { stroke: m.color, strokeWidth: 3, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (m.shape.kind) {
    case "point":
      return badge(d, m.shape.at, m.n, m.color);
    case "path":
      return [d.curve(m.shape.points, false, line), ...badge(d, m.shape.points[0]!, m.n, m.color)];
    case "area":
      return [d.polygon(m.shape.points, { fill: m.color + "26" }), d.curve(m.shape.points, true, line), ...badge(d, m.shape.points[0]!, m.n, m.color)];
    case "paint": {
      // A stroke: where the brush went, in its layer's color, half see-through (an erasing one dashed, in the mark's color).
      const at = m.shape.points[0]!;
      const fill = (LAYER_COLORS[m.shape.layer] ?? m.color) + "b3";
      const brush = m.shape.points.length < 2
        ? d.circle(at[0], at[1], m.shape.size / 2, m.shape.erase === true ? { stroke: m.color, strokeWidth: 3, strokeDasharray: [6, 4] } : { fill, stroke: m.color, strokeWidth: 1.5 })
        : d.curve(m.shape.points, false, m.shape.erase === true ? { ...line, strokeDasharray: [6, 4] } : { stroke: fill, strokeWidth: m.shape.size, strokeLinecap: "round", strokeLinejoin: "round" });
      return [brush, ...badge(d, at, m.n, m.color)];
    }
    case "label": {
      const at = m.shape.at;
      return [
        ...badge(d, at, m.n, m.color),
        d.text(m.shape.text, { x: at[0] + 16, y: at[1] }, { fontSize: 15, fill: m.color, valign: "middle", fontWeight: "bold", halo: "#ffffff" }),
      ];
    }
    case "arrow": {
      const [x1, y1] = m.shape.from;
      const [x2, y2] = m.shape.to;
      const a = Math.atan2(y2 - y1, x2 - x1);
      const head: Vec2[] = [[x2, y2], [x2 - 16 * Math.cos(a - 0.4), y2 - 16 * Math.sin(a - 0.4)], [x2 - 16 * Math.cos(a + 0.4), y2 - 16 * Math.sin(a + 0.4)]];
      return [d.line(x1, y1, x2, y2, line), d.polygon(head, { fill: m.color }), ...badge(d, m.shape.from, m.n, m.color)];
    }
  }
}

export function draw(...args: Parameters<typeof base.draw>): RootDrawing {
  const d = args[0];
  return [base.draw(...args), ...MARKS.flatMap((m) => mark(d, m))];
}
`;
}
