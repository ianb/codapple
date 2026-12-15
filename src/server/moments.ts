// Presets: a preset is a dapple manifest moment (dapple.json's `moments`), so
// `dapple run --moment`, `codapple render --moment` and any dapple host replay
// the same recipe. The page mounts the figure live at one (dapple's `moment`
// mount option), which needs the recipe's inputs file as data; it saves one
// from the running figure's recording; and each message keeps the inputs of
// the state it was sent on, as a file in the work.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MANIFEST } from "../node/figure.js";
import { FIGURE_FILE, localDir, newId } from "../node/work.js";
import type { FigureAt, InputLine, ParamValues } from "../shared/journal.js";
import type { PostFigure, SavePreset } from "../shared/protocol.js";

/** The most a message's recorded inputs may take as a file; past it the message keeps the state without them. */
export const INPUTS_CAP = 2 * 1024 * 1024;
/** Where messages' recorded inputs are kept in the work, beside its other assets. */
const INPUTS_DIR = join("assets", "inputs");

/** The inputs files Save preset writes (`newId("preset")`), and Keep moment wrote before it. */
const OWN_INPUTS = /^(preset|moment)-[0-9a-z-]+-inputs\.json$/;

const isPosition = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
/** Param values: a small record of scalars. */
function isParams(v: unknown): v is ParamValues {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const entries = Object.entries(v);
  return entries.length <= 200 && entries.every(([name, x]) => name.length <= 200 && (typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.length <= 10_000)));
}
/** Input lines: objects with a type (dapple checks the rest when it replays them). */
function isLines(v: unknown): v is InputLine[] {
  return Array.isArray(v) && v.every((e) => typeof e === "object" && e !== null && !Array.isArray(e) && typeof (e as InputLine).type === "string");
}

/** Whether a recording holds anything a replay needs: an input, a clock start or a motion setting. */
function worthKeeping(inputs: readonly InputLine[]): boolean {
  return inputs.length > 0;
}

/** The parsed inputs file of a preset, for the page to mount the figure at it; [] when the recipe names none. */
export async function presetInputs(dir: string, name: string): Promise<unknown> {
  const { readManifest } = await import("@ianb/dapple/headless");
  const moments = readManifest(dir).moments ?? {};
  const recipe = Object.hasOwn(moments, name) ? moments[name] : undefined;
  if (recipe === undefined) throw new Error("No such preset");
  return recipe.inputs === undefined ? [] : JSON.parse(readFileSync(join(dir, recipe.inputs), "utf8"));
}

/** Install a manifest with one moment changed, after dapple has validated it against the figure as it is. */
async function installMoments(dir: string, change: (moments: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  const { figureManifest, readManifest } = await import("@ianb/dapple/headless");
  const path = join(dir, MANIFEST);
  const original = readFileSync(path, "utf8");
  const manifest = readManifest(dir);
  const tmp = join(localDir(dir), newId("manifest") + ".json");
  try {
    const moments = change({ ...manifest.moments });
    const { preview, ...rest } = manifest;
    writeFileSync(tmp, JSON.stringify({ ...rest, moments, ...(preview !== undefined && Object.hasOwn(moments, preview) ? { preview } : {}) }));
    await figureManifest(join(dir, FIGURE_FILE), { out: tmp });
    if (JSON.parse(readFileSync(tmp, "utf8")).digest !== manifest.digest) throw new Error("The figure changed. Run codapple render to refresh the manifest first.");
    if (readFileSync(path, "utf8") !== original) throw new Error("The manifest changed while saving. Try again.");
    // The commit point: the checked candidate becomes the manifest.
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Save a preset: the recorded inputs as a sibling file (none when nothing was recorded), and the recipe in the
 * manifest. Dapple checks the candidate manifest, and the recipe itself (its params and inputs against the figure's
 * declaration), before it is installed; a recipe the figure would refuse is not saved.
 */
export async function savePreset(dir: string, preset: SavePreset): Promise<void> {
  const { momentPlan, readManifest } = await import("@ianb/dapple/headless");
  const manifest = readManifest(dir);
  const name = typeof preset.name === "string" ? preset.name.trim() : "";
  // (A leading @ is the menu's own: "@start" is From the start.)
  if (!name || name.length > 60 || name.startsWith("@") || /[\u0000-\u001f]/.test(name)) throw new Error("Give the preset a name: at most 60 characters, on one line, not starting with @");
  if (Object.hasOwn(manifest.moments ?? {}, name)) throw new Error(`There is already a preset called “${name}”`);
  const { inputs, seed, at, params } = preset;
  if (!Number.isSafeInteger(seed) || !isLines(inputs) || (at !== undefined && !isPosition(at)) || !isParams(params)) throw new Error("Invalid recording");
  const keep = worthKeeping(inputs);
  const file = newId("preset") + "-inputs.json";
  const recipe = { ...(keep && { inputs: file }), seed, ...(at !== undefined && { at }), ...(Object.keys(params).length > 0 && { params }) };
  // The recipe must be one the figure can start at: the same check a mount or a headless run makes.
  momentPlan({ module: { accepts: manifest.accepts ?? {}, params: manifest.accepts?.params ?? {} }, moment: recipe, name, inputs: keep ? inputs : [] });
  if (keep) writeFileSync(join(dir, file), JSON.stringify(inputs, null, 2) + "\n", { flag: "wx" });
  try {
    await installMoments(dir, (moments) => ({ ...moments, [name]: recipe }));
  } catch (e) {
    rmSync(join(dir, file), { force: true });
    throw e;
  }
}

/** Remove a preset and its inputs file (when no other preset uses the file). The preview's preset stays: renders use it. */
export async function deletePreset(dir: string, name: string): Promise<void> {
  const { readManifest } = await import("@ianb/dapple/headless");
  const manifest = readManifest(dir);
  const moments = manifest.moments ?? {};
  const recipe = Object.hasOwn(moments, name) ? moments[name] : undefined;
  if (recipe === undefined) throw new Error("No such preset");
  if (manifest.preview === name) throw new Error(`“${name}” is the preview that renders use; name another preview in dapple.json first`);
  if ((manifest.renderers?.checked?.length ?? 0) > 0 && Object.keys(moments).length === 1) throw new Error("The renderer checks need at least one preset");
  await installMoments(dir, (all) => Object.fromEntries(Object.entries(all).filter(([n]) => n !== name)));
  // Only a recording the page saved is the page's to remove: an authored inputs file stays.
  const file = recipe.inputs;
  if (file !== undefined && OWN_INPUTS.test(file) && !Object.entries(moments).some(([n, r]) => n !== name && r.inputs === file)) rmSync(join(dir, file), { force: true });
}

/**
 * The figure state of a message as the journal keeps it: the recorded inputs written under assets/inputs/, named by
 * their content (the same recording is one file). A recording over `INPUTS_CAP` is not kept: the entry says how
 * large it was, and the replay is the ticks alone from the state's params.
 */
export function keepFigureState(dir: string, given: PostFigure): FigureAt {
  const posted = checkedFigure(given);
  const { inputs: lines, ...replay } = posted.replay;
  if (!worthKeeping(lines)) return { ...posted, replay };
  const text = JSON.stringify(lines, null, 1) + "\n";
  const size = Buffer.byteLength(text);
  // Without the recording the replay is the ticks alone from the state's params (no inputs to count, for a figure without time).
  if (size > INPUTS_CAP) return { ...posted, replay: { ...replay, at: posted.tick === undefined ? 0 : Math.max(0, posted.tick - 1), exact: false, params: posted.params, tooLarge: size } };
  const path = join(INPUTS_DIR, createHash("sha256").update(text).digest("hex").slice(0, 16) + ".json");
  mkdirSync(join(dir, INPUTS_DIR), { recursive: true });
  if (!existsSync(join(dir, path))) writeFileSync(join(dir, path), text);
  return { ...posted, replay: { ...replay, inputs: path } };
}

/** A posted figure state, checked and built again field by field: nothing else of the body reaches the journal. */
export function checkedFigure(p: PostFigure): PostFigure {
  const bad = (what: string): never => {
    throw new Error(`Invalid figure state: ${what}`);
  };
  if (typeof p !== "object" || p === null || typeof p.replay !== "object" || p.replay === null) return bad("not an object");
  const r = p.replay;
  if (!Number.isSafeInteger(p.seed)) bad("seed");
  if (!isParams(p.params) || !isParams(r.params)) bad("params");
  if (p.tick !== undefined && !isPosition(p.tick)) bad("tick");
  if (!isPosition(r.at) || typeof r.exact !== "boolean") bad("replay position");
  if (!isLines(r.inputs)) bad("inputs");
  if (p.preset !== undefined && (typeof p.preset !== "string" || p.preset.length > 60)) bad("preset");
  if (r.dropped !== undefined && !isPosition(r.dropped)) bad("dropped");
  return {
    seed: p.seed,
    ...(p.tick === undefined ? {} : { tick: p.tick, paused: p.paused === true }),
    params: p.params,
    ...(p.preset === undefined ? {} : { preset: p.preset }),
    replay: { at: r.at, exact: r.exact, params: r.params, inputs: r.inputs, ...(r.dropped === undefined ? {} : { dropped: r.dropped }) },
  };
}

/** A posted mark's figure fields, checked: a tick, and params when given. */
export function checkedMarks<M extends { tick?: unknown; params?: unknown }>(marks: readonly M[]): M[] {
  return marks.map((k) => {
    const { tick, params, ...rest } = k;
    return { ...rest, ...(isPosition(tick) ? { tick, ...(isParams(params) ? { params } : {}) } : {}) } as M;
  });
}

/**
 * The parsed content of an inputs file beside the figure, by its name: a JSON file directly in the work folder
 * (no path, not the manifest), really there (a link out of the folder is refused).
 */
export function siblingInputs(dir: string, file: string): unknown {
  if (!/^[^/\\]+\.json$/.test(file) || file === MANIFEST) throw new Error("An inputs file is a JSON file beside the figure");
  const path = join(dir, file);
  if (!existsSync(path) || dirname(realpathSync(path)) !== realpathSync(dir)) throw new Error(`There is no inputs file ${file} in the work`);
  return JSON.parse(readFileSync(path, "utf8"));
}
