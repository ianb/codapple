import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MANIFEST, dappleBin, lastSnapshot } from "../node/figure.js";
import { FIGURE_FILE, localDir, newId } from "../node/work.js";
import type { Recording } from "../shared/protocol.js";

// The browser mount has no seek. Ask Dapple to replay the recipe, including
// initial settings, hit tests, clock readings, sparse alarms and held images.
export async function momentImage(dir: string, name: string): Promise<Buffer> {
  const out = localDir(dir, "moments", newId("run"));
  try {
    await promisify(execFile)(process.execPath, [dappleBin, "run", dir, "--moment", name, "--out", out]);
    const file = lastSnapshot(out);
    if (file === null) throw new Error("Dapple produced no snapshot");
    return readFileSync(file);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

export async function keepMoment(dir: string, recording: Recording): Promise<void> {
  const { figureManifest, readManifest } = await import("@ianb/dapple/headless");
  const path = join(dir, MANIFEST);
  const original = readFileSync(path, "utf8");
  const manifest = readManifest(dir);
  const name = recording.name.trim();
  if (!name || Object.hasOwn(manifest.moments ?? {}, name)) throw new Error("Choose a new moment name");
  if (manifest.accepts?.params?.view?.type === "text") throw new Error("A recording at the editor window size needs a portable viewport first");
  const timed = manifest.accepts?.time !== undefined && manifest.accepts.time !== "none";
  const { inputs, seed, completedTicks } = recording;
  if (!Number.isSafeInteger(seed) || !Array.isArray(inputs) || !Number.isSafeInteger(completedTicks) || completedTicks < 0) throw new Error("Invalid recording");
  if (timed && (!completedTicks || inputs.some(i => i.tick !== undefined && i.tick >= completedTicks))) {
    throw new Error("Play through the next tick before keeping this moment");
  }
  const file = newId("moment") + "-inputs.json";
  const tmp = join(localDir(dir), newId("manifest") + ".json");
  const moment = { inputs: file, seed, ...(timed && { at: completedTicks - 1 }) };
  writeFileSync(join(dir, file), JSON.stringify(inputs, null, 2) + "\n", { flag: "wx" });
  try {
    writeFileSync(tmp, JSON.stringify({ ...manifest, moments: { ...manifest.moments, [name]: moment } }));
    await figureManifest(join(dir, FIGURE_FILE), { out: tmp });
    if (JSON.parse(readFileSync(tmp, "utf8")).digest !== manifest.digest) throw new Error("The figure changed. Run codapple render to refresh the manifest first.");
    if (readFileSync(path, "utf8") !== original) throw new Error("The manifest changed while saving. Try again.");
    renameSync(tmp, path);
  } catch (e) {
    rmSync(join(dir, file), { force: true });
    throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}
