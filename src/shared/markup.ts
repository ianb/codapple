// Messages as one line of text with marks written inline, for the CLI and for
// agents: `put the castle {point 300,200} here and a road {path 300,200 420,260}`.
// Shapes: {point x,y} {path x,y x,y …} {area x,y x,y x,y …} {arrow x,y x,y}.
// A picture is {image assets/name.png}. Parsing gives the parts and marks a
// message holds; formatting turns them back into this text.
import type { Mark, MessageEntry, Part, Shape, Vec2 } from "./journal.js";

export class MarkupError extends Error {
  override name = "MarkupError";
}

function vec(s: string, raw: string): Vec2 {
  const pieces = s.split(",");
  const nums = pieces.map(Number);
  if (nums.length !== 2 || pieces.some((p) => p.trim() === "") || !nums.every(Number.isFinite)) throw new MarkupError(`"${s}" is not x,y in {${raw}}`);
  return [nums[0]!, nums[1]!];
}

function shapeOf(raw: string): Shape {
  const [kind, ...rest] = raw.trim().split(/\s+/);
  const pts = rest.map((r) => vec(r, raw));
  const need = (n: number): void => {
    if (pts.length < n) throw new MarkupError(`{${kind}} needs at least ${n} point${n === 1 ? "" : "s"}, got ${pts.length} in {${raw}}`);
  };
  switch (kind) {
    case "point":
      need(1);
      return { kind: "point", at: pts[0]! };
    case "path":
      need(2);
      return { kind: "path", points: pts };
    case "area":
      need(3);
      return { kind: "area", points: pts };
    case "arrow":
      need(2);
      return { kind: "arrow", from: pts[0]!, to: pts[1]! };
    default:
      throw new MarkupError(`unknown mark {${raw}}: use point, path, area, arrow or image`);
  }
}

/** Parse markup into parts and marks; `newMarkId` names each mark. */
export function parseMarkup(text: string, newMarkId: () => string): { parts: Part[]; marks: Mark[] } {
  const parts: Part[] = [];
  const marks: Mark[] = [];
  let at = 0;
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    const inner = m[1]!.trim();
    if (inner.startsWith("image ")) {
      parts.push({ image: inner.slice(6).trim() });
    } else {
      const mark: Mark = { id: newMarkId(), shape: shapeOf(inner) };
      marks.push(mark);
      parts.push({ mark: mark.id });
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return { parts, marks };
}

const r = (n: number): string => String(Math.round(n * 10) / 10);
const p = (v: Vec2): string => `${r(v[0])},${r(v[1])}`;

export function formatShape(s: Shape): string {
  switch (s.kind) {
    case "point":
      return `{point ${p(s.at)}}`;
    case "path":
    case "area":
      return `{${s.kind} ${s.points.map(p).join(" ")}}`;
    case "arrow":
      return `{arrow ${p(s.from)} ${p(s.to)}}`;
  }
}

/**
 * A message as markup text; long paths are shortened to their ends and length unless `full`.
 * With `numbers`, each mark is prefixed with the number its badge shows in renders: `[1]{point 380,600}`.
 */
export function formatMessage(m: Pick<MessageEntry, "parts" | "marks">, opts: { full?: boolean; numbers?: ReadonlyMap<string, number> } = {}): string {
  const marks = new Map(m.marks.map((k) => [k.id, k]));
  return m.parts
    .map((part) => {
      if ("text" in part) return part.text;
      if ("image" in part) return `{image ${part.image}}`;
      const mark = marks.get(part.mark);
      if (mark === undefined) return "{mark ?}";
      const n = opts.numbers?.get(part.mark);
      return `${n === undefined ? "" : `[${n}]`}${shapeText(mark, opts)}`;
    })
    .join("");
}

function shapeText(mark: Mark, opts: { full?: boolean }): string {
  {
    {
      const s = mark.shape;
      if (opts.full !== true && (s.kind === "path" || s.kind === "area") && s.points.length > 6) {
        const xs = s.points.map((q) => q[0]);
        const ys = s.points.map((q) => q[1]);
        return `{${s.kind} of ${s.points.length} points, from ${p(s.points[0]!)} to ${p(s.points.at(-1)!)}, within ${r(Math.min(...xs))},${r(Math.min(...ys))}..${r(Math.max(...xs))},${r(Math.max(...ys))}}`;
      }
      return formatShape(s);
    }
  }
}
