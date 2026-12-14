import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { Manifest } from "@ianb/dapple/headless";
import type { WorkInfo } from "../shared/work.js";

const root = join(dirname(createRequire(import.meta.url).resolve("@ianb/dapple")), "../..");
export const dappleBin = join(root, "bin/dapple.js");
export const MANIFEST = "dapple.json";

export function agentGuide(): string {
  // Works live outside this package and don't have their own node_modules.
  return readFileSync(join(root, "for-agents/AGENTS-snippet.md"), "utf8")
    .replaceAll("node_modules/@ianb/dapple", root)
    .replace("pnpm dapple manifest <figure-dir>", "codapple render")
    .replace(/To\s+see what a figure draws,[\s\S]*?To put/, "To see what a figure draws, read the transcript and snapshots printed by `codapple render`. To put");
}

export function manifestAt(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
}

export function writeManifest(dir: string, manifest: Manifest): void {
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2) + "\n");
}

export function newManifest(info: WorkInfo): Manifest {
  const { title, kind, intention, formerly } = info;
  return {
    title, description: intention.trim() || title,
    moments: { start: { at: 0 } }, preview: "start", renderers: { checked: [] },
    hosts: { codapple: { kind, intention, formerly } },
  };
}

/** Use the installed launcher, including its GPU lock for renderer checks. */
export function refreshManifest(dir: string, check = false): void {
  const r = spawnSync(process.execPath, [dappleBin, "manifest", dir, ...(check ? ["--check"] : [])], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.error?.message ?? (r.stderr + r.stdout).trim());
}

/** Follow the capture index even when the last position reuses an earlier PNG. */
export function lastSnapshot(out: string): string | null {
  try {
    const index = JSON.parse(readFileSync(join(out, "captures.json"), "utf8"));
    const file = index.captures.at(-1)?.file;
    if (index.complete && typeof file === "string" && basename(file) === file && file.endsWith(".png") && existsSync(join(out, file))) return join(out, file);
  } catch { /* no completed run */ }
  return null;
}
