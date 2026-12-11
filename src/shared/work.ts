// A work's data as both sides see it (DESIGN.md, "A work is a folder"): its
// info, its kind, and the person's paint. Pure, shared by server and page.
import type { Vec2 } from "./journal.js";

export type WorkInfo = {
  /** The kind of picture: which paint layers and starter sketch it has (kinds.ts). */
  kind: string;
  title: string;
  /** What the person set out to make, in their words: the first instruction. */
  intention: string;
  width: number;
  height: number;
};

/** One brush stroke on a layer: painting adds, erasing removes. `size` is the brush diameter in work units. */
export type Stroke = { id: string; erase?: boolean; size: number; points: Vec2[] };

/** Text the person placed to be lettered on the picture: at a point, or naming an area they painted. */
export type Label = { id: string; text: string; at: Vec2; area?: Vec2[] };

export type Paint = { layers: Record<string, Stroke[]>; labels: Label[] };

export const EMPTY_PAINT: Paint = { layers: {}, labels: [] };

/** A one-line description of what changed between two paints, for commit messages and the journal. */
export function paintSummary(before: Paint, after: Paint): string {
  const parts: string[] = [];
  const ids = new Set([...Object.keys(before.layers), ...Object.keys(after.layers)]);
  for (const layer of [...ids].sort()) {
    const was = new Set((before.layers[layer] ?? []).map((s) => s.id));
    const now = after.layers[layer] ?? [];
    const added = now.filter((s) => !was.has(s.id));
    const removed = (before.layers[layer] ?? []).length - (now.length - added.length);
    const paint = added.filter((s) => s.erase !== true).length;
    const erase = added.length - paint;
    if (paint > 0) parts.push(`${paint} ${layer} stroke${paint === 1 ? "" : "s"}`);
    if (erase > 0) parts.push(`${erase} ${layer} erase${erase === 1 ? "" : "s"}`);
    if (removed > 0) parts.push(`${removed} ${layer} undone`);
  }
  const oldLabels = new Map(before.labels.map((l) => [l.id, l]));
  for (const l of after.labels) {
    const was = oldLabels.get(l.id);
    if (was === undefined) parts.push(`label "${l.text}"`);
    else if (was.text !== l.text || was.at[0] !== l.at[0] || was.at[1] !== l.at[1]) parts.push(`label "${l.text}" changed`);
    oldLabels.delete(l.id);
  }
  for (const l of oldLabels.values()) parts.push(`label "${l.text}" removed`);
  return parts.length === 0 ? "no change" : parts.join("; ");
}
