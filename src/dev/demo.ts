// A demo work: an archipelago painted roughly the way a person would, with
// a lake, a range, a river and two labels, all in its first message (paint is
// part of what the person says), so an agent has something to draw and a page
// has something to show. `codapple dev demo <dir>`.
import type { Mark, Part, Vec2 } from "../shared/journal.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { WORK_FILE, appendEntry, initWork, newId, readInfo } from "../node/work.js";

type Stroke = { size: number; points: Vec2[] };

function blob(_id: string, cx: number, cy: number, rx: number, ry: number, size: number, turns = 2): Stroke {
  // A spiral filling an oval, as a brush would scrub a shape in.
  const points: Vec2[] = [];
  const steps = 40 * turns;
  for (let i = 0; i <= steps; i++) {
    const a = (i / 40) * Math.PI * 2;
    const k = 1 - i / steps;
    const wob = 1 + 0.12 * Math.sin(a * 3 + cx);
    points.push([Math.round(cx + Math.cos(a) * rx * k * wob), Math.round(cy + Math.sin(a) * ry * k * wob)]);
  }
  return { size, points };
}

const LAYERS: [string, Stroke[]][] = [
  ["land", [blob("1", 470, 420, 230, 170, 90), blob("2", 860, 300, 120, 90, 70), blob("3", 900, 620, 90, 60, 60), blob("4", 260, 700, 60, 40, 40, 1)]],
  ["mountains", [{ size: 40, points: [[380, 330], [430, 360], [480, 350], [540, 390], [580, 380]] }]],
  ["water", [blob("6", 520, 480, 40, 26, 30, 1)]],
  ["rivers", [{ size: 6, points: [[520, 480], [500, 520], [470, 560], [430, 590], [380, 600]] }]],
];

/** The demo's first message: the intention, then the painted islands, range, lake and river, and two names. */
export function demoMessage(intention: string): { parts: Part[]; marks: Mark[] } {
  const marks: Mark[] = [];
  const parts: Part[] = [{ text: `${intention} ` }];
  const add = (shape: Mark["shape"], text: string): void => {
    const id = `k-demo-${marks.length + 1}`;
    marks.push({ id, shape });
    parts.push({ mark: id }, { text });
  };
  for (const [layer, strokes] of LAYERS) for (const s of strokes) add({ kind: "paint", layer, size: s.size, points: s.points }, " ");
  add({ kind: "label", at: [470, 470], text: "Varrow" }, " ");
  add({ kind: "label", at: [480, 310], text: "The Teeth" }, "");
  return { parts, marks };
}

export function makeDemo(dir: string, intention: string): string {
  // The intention goes in as the first message with the paint, not as initWork's text-only one.
  const root = initWork(dir, { kind: "map", title: "The Varrow Isles", intention: "", width: 1200, height: 860 });
  writeFileSync(join(root, WORK_FILE), `${JSON.stringify({ ...readInfo(root), intention }, null, 2)}\n`);
  appendEntry(root, { type: "message", id: newId("m"), thread: newId("t"), by: "person", ...demoMessage(intention) });
  appendEntry(root, {
    type: "message",
    id: newId("m"),
    thread: newId("t"),
    by: "person",
    parts: [{ text: "Put a harbor town here " }, { mark: "k-demo-h1" }, { text: " where the river meets the sea, and a lighthouse on the little island " }, { mark: "k-demo-h2" }],
    marks: [
      { id: "k-demo-h1", shape: { kind: "point", at: [380, 600] } },
      { id: "k-demo-h2", shape: { kind: "point", at: [260, 700] } },
    ],
  });
  return root;
}
