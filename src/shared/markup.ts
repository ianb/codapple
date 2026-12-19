// Messages as one line of text with marks written inline, for the CLI and for
// agents: `put the castle {point 300,200} here and a road {path 300,200 420,260}`.
// Shapes: {point x,y} {path x,y x,y …} {area x,y x,y x,y …} {arrow x,y x,y},
// and a brush stroke painted while talking: {paint land 24px x,y x,y …} (or
// {erase land …}), and a name to letter on the picture: {label x,y Some Name}. A span's end is {/n}, n the number of its mark (`[n]` before
// a mark gives it that number; otherwise marks count 1, 2, … in the text).
// A mark made while the figure was playing ends with the tick it was made at: {point 300,200 @240}
// (a label's comes before its name: {label 300,200 @240 Some Name}).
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

/** A mark's text without its tick: `@240` as the last word, or for a label the word after its place. */
function splitTick(raw: string): { raw: string; tick?: number } {
  const words = raw.trim().split(/\s+/);
  const at = words[0] === "label" ? 2 : words.length - 1;
  const m = at >= 1 && (words[0] !== "label" || words.length > 3) ? /^@(\d+)$/.exec(words[at] ?? "") : null;
  if (m === null) return { raw };
  return { raw: [...words.slice(0, at), ...words.slice(at + 1)].join(" "), tick: Number(m[1]) };
}

function shapeOf(raw: string): Shape {
  const [kind, ...words] = raw.trim().split(/\s+/);
  if (kind === "paint" || kind === "erase") {
    const [layer, sizeText, ...rest] = words;
    const size = Number(sizeText?.replace(/px$/, ""));
    if (layer === undefined || sizeText === undefined || !sizeText.endsWith("px") || !Number.isFinite(size)) throw new MarkupError(`{${kind}} is {${kind} <layer> <size>px x,y …}, got {${raw}}`);
    const points = rest.map((r) => vec(r, raw));
    if (points.length < 1) throw new MarkupError(`{${kind}} needs at least 1 point in {${raw}}`);
    return { kind: "paint", layer, size, points, ...(kind === "erase" ? { erase: true } : {}) };
  }
  if (kind === "label") {
    const [at, ...text] = words;
    if (at === undefined || text.length === 0) throw new MarkupError(`{label} is {label x,y Some name}, got {${raw}}`);
    return { kind: "label", at: vec(at, raw), text: text.join(" ") };
  }
  const rest = words;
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
      throw new MarkupError(`unknown mark {${raw}}: use point, path, area, arrow, paint, erase, label or image`);
  }
}

/** Parse markup into parts and marks; `newMarkId` names each mark. */
export function parseMarkup(text: string, newMarkId: () => string): { parts: Part[]; marks: Mark[] } {
  const parts: Part[] = [];
  const marks: Mark[] = [];
  const byNumber = new Map<number, string>();
  let at = 0;
  for (const m of text.matchAll(/(?:\[(\d+)\])?\{([^{}]*)\}/g)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    const inner = m[2]!.trim();
    if (inner.startsWith("image ")) {
      if (m[1] !== undefined) parts.push({ text: `[${m[1]}]` });
      parts.push({ image: inner.slice(6).trim() });
    } else if (inner.startsWith("/")) {
      if (m[1] !== undefined) parts.push({ text: `[${m[1]}]` });
      const n = Number(inner.slice(1).trim());
      const mark = byNumber.get(n);
      if (mark === undefined) throw new MarkupError(`{${inner}} ends a span, but no mark before it is numbered ${inner.slice(1).trim()}`);
      parts.push({ end: mark });
    } else {
      const split = splitTick(inner);
      const mark: Mark = { id: newMarkId(), shape: shapeOf(split.raw), ...(split.tick === undefined ? {} : { tick: split.tick }) };
      marks.push(mark);
      parts.push({ mark: mark.id });
      byNumber.set(m[1] !== undefined ? Number(m[1]) : marks.length, mark.id);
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
    case "paint":
      return `{${s.erase === true ? "erase" : "paint"} ${s.layer} ${r(s.size)}px ${s.points.map(p).join(" ")}}`;
    case "image":
      return "{image " + s.src + "}";
    case "label":
      return `{label ${p(s.at)} ${s.text.replace(/[{}]/g, "")}}`;
  }
}

/**
 * A message as markup text; long paths and strokes are shortened to their ends and extent unless `full`.
 * With `numbers`, each mark is prefixed with the number its badge shows in renders: `[1]{point 380,600}`.
 * A span's end is `{/n}`; without `numbers`, a mark that has one is numbered by its place in the message.
 */
export function formatMessage(m: Pick<MessageEntry, "parts" | "marks">, opts: { full?: boolean; numbers?: ReadonlyMap<string, number> } = {}): string {
  const marks = new Map(m.marks.map((k) => [k.id, k]));
  const ended = new Set(m.parts.flatMap((part) => ("end" in part ? [part.end] : [])));
  const local = new Map(m.parts.flatMap((part) => ("mark" in part ? [part.mark] : [])).map((id, i) => [id, i + 1]));
  const number = (id: string): number | undefined => opts.numbers?.get(id) ?? (ended.has(id) ? local.get(id) : undefined);
  return m.parts
    .map((part) => {
      if ("text" in part) return part.text;
      if ("image" in part) return `{image ${part.image}}`;
      if ("end" in part) return `{/${number(part.end) ?? "?"}}`;
      const mark = marks.get(part.mark);
      if (mark === undefined) return "{mark ?}";
      const n = number(part.mark);
      return `${n === undefined ? "" : `[${n}]`}${withTick(shapeText(mark, opts), mark)}`;
    })
    .join("");
}

/** A mark's markup with the tick it was made at: before a label's name, else last. */
function withTick(text: string, mark: Mark): string {
  if (mark.tick === undefined) return text;
  if (mark.shape.kind === "label") return text.replace(/^(\{label \S+)/, `$1 @${mark.tick}`);
  return `${text.slice(0, -1)} @${mark.tick}}`;
}

function shapeText(mark: Mark, opts: { full?: boolean }): string {
  const s = mark.shape;
  if (opts.full !== true && (s.kind === "path" || s.kind === "area" || s.kind === "paint") && s.points.length > 6) {
    const xs = s.points.map((q) => q[0]);
    const ys = s.points.map((q) => q[1]);
    const head = s.kind === "paint" ? `${s.erase === true ? "erase" : "paint"} ${s.layer} ${r(s.size)}px` : s.kind;
    return `{${head} of ${s.points.length} points, from ${p(s.points[0]!)} to ${p(s.points.at(-1)!)}, within ${r(Math.min(...xs))},${r(Math.min(...ys))}..${r(Math.max(...xs))},${r(Math.max(...ys))}}`;
  }
  return formatShape(s);
}
