// A demo work: an archipelago painted roughly the way a person would, with
// a lake, a range, a river and two labels, so an agent has something to draw
// and a page has something to show. `codapple dev demo <dir>`.
import type { Vec2 } from "../shared/journal.js";
import type { Paint, Stroke } from "../shared/work.js";
import { appendEntry, commitPaths, initWork, newId, writePaint } from "../node/work.js";

function blob(id: string, cx: number, cy: number, rx: number, ry: number, size: number, turns = 2): Stroke {
  // A spiral filling an oval, as a brush would scrub a shape in.
  const points: Vec2[] = [];
  const steps = 40 * turns;
  for (let i = 0; i <= steps; i++) {
    const a = (i / 40) * Math.PI * 2;
    const k = 1 - i / steps;
    const wob = 1 + 0.12 * Math.sin(a * 3 + cx);
    points.push([Math.round(cx + Math.cos(a) * rx * k * wob), Math.round(cy + Math.sin(a) * ry * k * wob)]);
  }
  return { id, size, points };
}

export const DEMO_PAINT: Paint = {
  layers: {
    land: [blob("s-demo-1", 470, 420, 230, 170, 90), blob("s-demo-2", 860, 300, 120, 90, 70), blob("s-demo-3", 900, 620, 90, 60, 60), blob("s-demo-4", 260, 700, 60, 40, 40, 1)],
    mountains: [{ id: "s-demo-5", size: 40, points: [[380, 330], [430, 360], [480, 350], [540, 390], [580, 380]] }],
    water: [blob("s-demo-6", 520, 480, 40, 26, 30, 1)],
    rivers: [{ id: "s-demo-7", size: 6, points: [[520, 480], [500, 520], [470, 560], [430, 590], [380, 600]] }],
  },
  labels: [
    { id: "l-demo-1", text: "Varrow", at: [470, 470] },
    { id: "l-demo-2", text: "The Teeth", at: [480, 310] },
  ],
};

export function makeDemo(dir: string, intention: string): string {
  const root = initWork(dir, { kind: "map", title: "The Varrow Isles", intention, width: 1200, height: 860 });
  writePaint(root, DEMO_PAINT);
  const commit = commitPaths(root, "paint: the demo archipelago");
  appendEntry(root, { type: "paint", by: "person", summary: "4 land strokes; 1 mountains stroke; 1 water stroke; 1 rivers stroke; 2 labels" }, { commit });
  appendEntry(root, {
    type: "message",
    id: newId("m"),
    thread: newId("t"),
    by: "person",
    parts: [{ text: "Put a harbor town here " }, { mark: "k-demo-1" }, { text: " where the river meets the sea, and a lighthouse on the little island " }, { mark: "k-demo-2" }],
    marks: [
      { id: "k-demo-1", shape: { kind: "point", at: [380, 600] } },
      { id: "k-demo-2", shape: { kind: "point", at: [260, 700] } },
    ],
  });
  return root;
}
