import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSketchTypes, figureManifest, readManifest } from "@ianb/dapple/headless";
import { migrate } from "../src/node/migrate.js";
import { convertSource } from "../src/node/migrate-source.js";
import { initWork, readInfo } from "../src/node/work.js";
import { lastSnapshot, writeManifest } from "../src/node/figure.js";
import { deletePreset, keepFigureState, presetInputs, savePreset, INPUTS_CAP } from "../src/server/moments.js";
import { captionFigure } from "../src/server/agents.js";
import { buildFigure, clientBundler, drawingResolver } from "../src/server/bundle.js";
import { overlayFigure } from "../src/node/overlay.js";
import { kindOf } from "../src/shared/kinds.js";

const temp = () => mkdtempSync(join(tmpdir(), "codapple-figure-"));
const info = { title: "Harbor", kind: "picture", intention: "At dusk", width: 500, height: 350 };

test("a long-lived editor picks up new helper imports without restarting", async () => {
  const root = temp();
  mkdirSync(join(root, "browser"));
  mkdirSync(join(root, "core"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const entry = join(root, "browser/bundle.ts");
  const helpers = join(root, "core/helper-modules.ts");
  writeFileSync(entry, 'import { names } from "../core/helper-modules.js"; export async function bundleEntry() { return names; }');
  writeFileSync(helpers, 'export const names = "motion";');
  const { resolver } = drawingResolver(pathToFileURL(entry).href);
  const first = await resolver();
  assert.equal(await first.bundleEntry("figure.ts"), "motion");
  assert.equal(await resolver(), first);
  writeFileSync(helpers, 'export const names = "motion, movements";');
  assert.equal(await (await resolver()).bundleEntry("figure.ts"), "motion, movements");
});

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

test("save a timed preset with its inputs and params, verify its replay on SVG, serve its inputs, delete it", async () => {
  const dir = initWork(temp(), info);
  const file = join(dir, "figure.ts");
  writeFileSync(file, `import type { DrawTools, Msg } from "@ianb/dapple";
export const accepts = { time: "always", params: { reset: { type: "button" }, grow: { type: "number", min: 0, max: 4, default: 1 } } } as const;
export function init() { return 0; }
export function update(n: number, msg: Msg<typeof accepts>) { return msg.type === "button" ? 0 : n + 1; }
export function draw(d: DrawTools<typeof accepts>, n: number, p: { grow: number }) { return d.circle(40, 40, n * p.grow + 1, { fill: "blue" }); }`);
  writeManifest(dir, { ...readManifest(dir), renderers: { checked: ["svg"] } });
  await figureManifest(file);
  const preset = { version: "test", name: "reset", seed: 7, at: 5, params: { grow: 2 }, inputs: [{ type: "button", tick: 3, name: "reset" }] };
  await savePreset(dir, preset);
  const kept = readManifest(dir).moments!.reset!;
  assert.deepEqual({ at: kept.at, seed: kept.seed, params: kept.params }, { at: 5, seed: 7, params: { grow: 2 } });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, kept.inputs!), "utf8")), preset.inputs);
  assert.deepEqual(await presetInputs(dir, "reset"), preset.inputs);
  await figureManifest(file, { check: true });
  await assert.rejects(savePreset(dir, preset), /already a preset called “reset”/);
  // A recipe the figure would refuse is not saved: a param out of range, an input it does not accept.
  await assert.rejects(savePreset(dir, { ...preset, name: "big", params: { grow: 40 } }), /initial param "grow"/);
  await assert.rejects(savePreset(dir, { ...preset, name: "wrong", inputs: [{ type: "button", tick: 1, name: "missing" }] }), /no declared param named "missing"/);
  assert.deepEqual(Object.keys(readManifest(dir).moments!).sort(), ["reset", "start"]);
  await assert.rejects(deletePreset(dir, "start"), /is the preview/);
  await deletePreset(dir, "reset");
  assert.deepEqual(Object.keys(readManifest(dir).moments!), ["start"]);
  assert.equal(readdirSync(dir).includes(kept.inputs!), false);
  // A preset that names an authored inputs file: deleting the preset leaves the file.
  writeFileSync(join(dir, "tour.json"), JSON.stringify([{ type: "button", tick: 1, name: "reset" }]));
  writeManifest(dir, { ...readManifest(dir), moments: { ...readManifest(dir).moments, tour: { inputs: "tour.json", at: 3 } } });
  await deletePreset(dir, "tour");
  assert.ok(readdirSync(dir).includes("tour.json"));
  await assert.rejects(savePreset(dir, { ...preset, name: "@start" }), /not starting with @/);
});

test("a message's figure state keeps its recorded inputs as a file named by content, and not past the cap", () => {
  const dir = initWork(temp(), info);
  const replay = { at: 9, exact: true, params: {} };
  const posted = { seed: 3, tick: 10, paused: true, params: { grow: 2 }, replay: { ...replay, inputs: [{ type: "param", tick: 4, name: "grow", value: 2 }] } };
  const kept = keepFigureState(dir, posted);
  assert.match(kept.replay.inputs!, /^assets\/inputs\/[0-9a-f]{16}\.json$/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, kept.replay.inputs!), "utf8")), posted.replay.inputs);
  assert.equal(keepFigureState(dir, posted).replay.inputs, kept.replay.inputs, "the same recording is one file");
  // Nothing recorded: no file.
  assert.deepEqual(keepFigureState(dir, { ...posted, replay: { ...replay, inputs: [] } }).replay, replay);
  // Too large: the state is kept without the inputs, and says so; the replay starts from the state's params.
  const many = Array.from({ length: Math.ceil(INPUTS_CAP / 40) }, (_, i) => ({ type: "mousemove", tick: i, x: i % 500, y: 100 }));
  const big = keepFigureState(dir, { ...posted, replay: { ...replay, inputs: many } });
  assert.equal(big.replay.inputs, undefined);
  assert.ok(big.replay.tooLarge! > INPUTS_CAP);
  assert.deepEqual(big.replay.params, { grow: 2 });
  assert.deepEqual({ at: big.replay.at, exact: big.replay.exact }, { at: 9, exact: false });
  // Without time the fallback has no inputs to count.
  const { tick: _tick, paused: _paused, ...still } = posted;
  assert.equal(keepFigureState(dir, { ...still, replay: { at: many.length, exact: true, params: {}, inputs: many } }).replay.at, 0);
  // A malformed state is refused, and nothing of an unknown field is kept.
  for (const bad of [{ ...posted, seed: 1.5 }, { ...posted, params: { grow: { deep: 1 } } }, { ...posted, tick: -1 }, { ...posted, replay: { ...replay, inputs: "x" } }, { ...posted, replay: { at: 1, exact: true, inputs: [] } }, { ...posted, replay: { ...replay, inputs: [3] } }]) {
    assert.throws(() => keepFigureState(dir, bad as never), /Invalid figure state/);
  }
  assert.deepEqual(Object.keys(keepFigureState(dir, { ...posted, extra: "x", replay: { ...posted.replay, more: 1 } } as never)).sort(), ["params", "paused", "replay", "seed", "tick"]);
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

test("an untimed preset with nothing recorded has no inputs file; a stale source is refused and leaves no orphan inputs", async () => {
  const dir = initWork(temp(), info);
  const recording = { version: "v", name: "Morning", seed: 42, params: {}, inputs: [] };
  await savePreset(dir, recording);
  const kept = readManifest(dir).moments!.Morning!;
  assert.deepEqual(kept, { seed: 42 });
  const files = readdirSync(dir);
  const before = readFileSync(join(dir, "dapple.json"), "utf8");
  const entry = join(dir, "figure.ts");
  writeFileSync(entry, readFileSync(entry, "utf8") + "\n// edit\n");
  await assert.rejects(savePreset(dir, { ...recording, name: "Later", inputs: [{ type: "motion", reduced: false }] }), /refresh the manifest|motion/);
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
