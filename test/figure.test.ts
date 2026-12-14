import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSketchTypes, figureManifest, readManifest } from "@ianb/dapple/headless";
import { migrate } from "../src/node/migrate.js";
import { convertSource } from "../src/node/migrate-source.js";
import { initWork, readInfo } from "../src/node/work.js";
import { lastSnapshot, writeManifest } from "../src/node/figure.js";
import { keepMoment } from "../src/server/moments.js";
import { captionFigure } from "../src/server/agents.js";
import { buildFigure, clientBundler } from "../src/server/bundle.js";
import { overlayFigure } from "../src/node/overlay.js";
import { kindOf } from "../src/shared/kinds.js";

const temp = () => mkdtempSync(join(tmpdir(), "codapple-figure-"));
const info = { title: "Harbor", kind: "picture", intention: "At dusk", width: 500, height: 350 };

test("both templates and the mock are valid figures, with a browser bundle and a CPU SVG check", async () => {
  const page = await clientBundler({ watch: false, onBuild() {} });
  try {
    assert.deepEqual(page.errors(), []);
    assert.ok(page.output("app.js"));
  } finally { await page.dispose(); }
  for (const kind of ["picture", "map"]) {
    const dir = initWork(temp(), { ...info, kind });
    const file = join(dir, "figure.ts");
    const manifest = readManifest(dir);
    assert.deepEqual(manifest.accepts, { time: "none" });
    assert.deepEqual(manifest.hosts?.codapple, { kind, intention: info.intention });
    assert.equal(manifest.preview, "start");
    assert.equal(readInfo(dir).width, 500);
    writeManifest(dir, { ...manifest, renderers: { checked: ["svg"] } });
    await figureManifest(file, { check: true });
    const source = captionFigure(readFileSync(file, "utf8"), "Hello");
    assert.match(source, /export const accepts = {}/);
    assert.match(source, /d.text\(MOCK_CAPTION/);
    writeFileSync(file, source);
    assert.deepEqual(await checkSketchTypes([file]), []);
    assert.ok((await buildFigure(file)).ok);
    writeFileSync(join(dir, "codapple-base-tea.ts"), source);
    writeFileSync(file, overlayFigure({ kind: kindOf(kind), marks: [{ mark: { id: "point", shape: { kind: "point", at: [30, 30] } }, n: 1, color: "#ff0000" }] }));
    assert.deepEqual(await checkSketchTypes([file]), []);
    await figureManifest(file);
    await figureManifest(file, { check: true });
  }
});

test("the final snapshot may reuse an earlier image", () => {
  const dir = temp();
  const file = "tick-0004.png";
  writeFileSync(join(dir, file), "");
  writeFileSync(join(dir, "captures.json"), JSON.stringify({ complete: true, captures: [{ position: 4, file }, { position: 19, file, unchanged: true }] }));
  assert.equal(lastSnapshot(dir), join(dir, file));
});

test("record a timed moment at the last completed tick and verify replay on SVG", async () => {
  const dir = initWork(temp(), info);
  const file = join(dir, "figure.ts");
  writeFileSync(file, `import type { DrawTools, Msg } from "@ianb/dapple";
export const accepts = { time: "always", params: { reset: { type: "button" } } } as const;
export function init() { return 0; }
export function update(n: number, msg: Msg<typeof accepts>) { return msg.type === "button" ? 0 : n + 1; }
export function draw(d: DrawTools<typeof accepts>, n: number) { return d.circle(40, 40, n+1, { fill: "blue" }); }`);
  writeManifest(dir, { ...readManifest(dir), renderers: { checked: ["svg"] } });
  await figureManifest(file);
  const recording = { version: "test", name: "reset", seed: 7, completedTicks: 6, inputs: [{ type: "button", tick: 3, name: "reset" }] };
  await keepMoment(dir, recording);
  const kept = readManifest(dir).moments!.reset!;
  assert.equal(kept.at, 5);
  assert.equal(kept.seed, 7);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, kept.inputs!), "utf8")), recording.inputs);
  await figureManifest(file, { check: true });
  await assert.rejects(keepMoment(dir, recording), /new moment name/);
  await assert.rejects(keepMoment(dir, { ...recording, name: "later", completedTicks: 3 }), /next tick/);
});

test("dry run is inert, write converts code and piece data and keeps journal bytes", async () => {
  const dir = temp();
  const old = `import type { View, Msg } from "@ianb/dapple";
export const canvas = { width: 500, height: 350 };
export const params = { reset: { type: "trigger" } } as const;
export function init() { return 0; }
export function update(n: number, msg: Msg) { return msg.type === "trigger" ? 0 : msg.frame; }
export function activity(n: number) { return { n }; }
export function draw(v: View, n: number) {
  const mark = v.picture({ key: "disk" }, () => v.circle(0, 0, 9, { stroke: "blue", weight: 2 }));
  return v.at({ rotate: Math.PI / 2 }, v.group({}, v.place(mark, 10, n+1)));
}`;
  writeFileSync(join(dir, "work.json"), JSON.stringify(info));
  writeFileSync(join(dir, "sketch-tea.ts"), old);
  writeFileSync(join(dir, "journal.jsonl"), "\n");
  writeFileSync(join(dir, "piece.json"), JSON.stringify({ frame: 5, events: "events.json", fill: "black" }));
  writeFileSync(join(dir, "events.json"), JSON.stringify([{ frame: 3, type: "trigger", name: "reset" }]));
  const content = () => readdirSync(dir).map(f => [f, readFileSync(join(dir, f), "utf8")]);
  const before = content();
  const dry = await migrate(dir, false);
  assert.deepEqual(content(), before);
  assert.ok(dry.ok, dry.report);
  assert.match(dry.report, /SVG check passed/);
  const written = await migrate(dir, true);
  assert.ok(written.ok, written.report);
  const source = readFileSync(join(dir, "figure.ts"), "utf8");
  assert.match(source, /rotate: .*180 \/ Math.PI/);
  assert.equal(source.match(/isolate: true/g)?.length, 1);
  assert.match(source, /strokeWidth: 2/);
  assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), "\n");
  const manifest = readManifest(dir);
  assert.deepEqual(manifest.moments?.preview, { at: 5, inputs: "inputs.json" });
  assert.deepEqual(manifest.hosts?.gallery, { fill: "black" });
  assert.equal(manifest.summary, true);
  assert.equal(manifest.accepts?.time, "always");
  assert.ok(!Object.hasOwn(manifest, "inputs"));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "inputs.json"), "utf8")), [{ tick: 3, type: "button", name: "reset" }]);
  assert.match((await migrate(dir, true)).report, /Already/);
});

test("migration declares presses and releases independently and avoids redundant drag phases", () => {
  for (const [phases, expected] of [
    [["down"], ["down"]], [["up"], ["up"]], [["down", "up"], ["down", "up"]],
    [["down", "move", "up"], ["drag", "hover"]], [["click", "leave"], ["click", "hover"]],
  ] as const) {
    const checks = phases.map(p => `msg.phase === "${p}"`).join(" || ");
    const issues: string[] = [];
    const source = convertSource("figure.ts", `export function update(n: number, msg: Msg) {
      return msg.type === "pointer" && (${checks}) ? n + 1 : n;
    }`, true, issues);
    assert.deepEqual(issues, []);
    assert.match(source, /Msg<typeof accepts>/);
    assert.ok(source.includes(`pointer: ${JSON.stringify(expected)}`), source);
  }
});

test("migration reports an SVG omission without accepting it or blocking the GPU figure", async () => {
  const dir = temp();
  writeFileSync(join(dir, "work.json"), JSON.stringify(info));
  writeFileSync(join(dir, "sketch-tea.ts"), `import type { View, Msg } from "@ianb/dapple";
export const canvas = { width: 500, height: 350 };
export function init() { return 0; }
export function update(n: number, msg: Msg) { return msg.type === "pointer" && msg.phase === "up" ? n + 1 : n; }
export function draw(v: View, n: number) {
  return v.line(10, 10, 100, 100 + n, { stroke: "red", weight: 12, brush: "oil" });
}`);
  const result = await migrate(dir, true);
  assert.ok(result.ok, result.report);
  assert.match(result.report, /bristle unsupported in SVG/);
  const manifest = readManifest(dir);
  assert.deepEqual(manifest.accepts?.pointer, ["up"]);
  assert.deepEqual(manifest.renderers, { checked: [] });
});

test("untimed recordings keep the clock header, reject stale source and leave no orphan inputs", async () => {
  const dir = initWork(temp(), info);
  const recording = { version: "v", name: "Morning", seed: 42, completedTicks: 0, inputs: [{ type: "today", date: "2026-12-14" }] };
  await keepMoment(dir, recording);
  const kept = readManifest(dir).moments!.Morning!;
  assert.equal(kept.at, undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, kept.inputs!), "utf8")), recording.inputs);
  const files = readdirSync(dir);
  const before = readFileSync(join(dir, "dapple.json"), "utf8");
  const entry = join(dir, "figure.ts");
  writeFileSync(entry, readFileSync(entry, "utf8") + "\n// edit\n");
  await assert.rejects(keepMoment(dir, { ...recording, name: "Later" }), /refresh the manifest/);
  assert.equal(readFileSync(join(dir, "dapple.json"), "utf8"), before);
  assert.deepEqual(readdirSync(dir), files);
});

test("an ambiguous angle blocks even a requested write", async () => {
  const dir = temp();
  const source = `import type { View } from "@ianb/dapple";
export const canvas = { width: 500, height: 350 };
const transform = { rotate: Math.PI };
export function draw(v: View) { return v.at(transform, v.background("blue")); }`;
  writeFileSync(join(dir, "sketch-tea.ts"), source);
  writeFileSync(join(dir, "work.json"), JSON.stringify(info));
  const result = await migrate(dir, true);
  assert.equal(result.ok, false);
  assert.match(result.report, /review a rotation/);
  assert.deepEqual(readdirSync(dir).sort(), ["sketch-tea.ts", "work.json"]);
  assert.equal(readFileSync(join(dir, "sketch-tea.ts"), "utf8"), source);
});
