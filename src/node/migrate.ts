// A dry run and a write do the same work on a disposable copy. Only a
// successful write installs files, retaining the originals under .codapple.
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkSketchTypes, formatSketchTypeError, figureManifest, type Manifest } from "@ianb/dapple/headless";
import { MANIFEST, manifestAt, newManifest, writeManifest } from "./figure.js";
import { FIGURE_FILE, JOURNAL_FILE, LOCAL_DIR, SVG_INFO, localDir, readInfo } from "./work.js";
import { convertSource } from "./migrate-source.js";

const old = "sketch-tea.ts";
function convertPiece(dir: string, manifest: Manifest, timed: boolean, changed: Set<string>, retired: Set<string>, issues: string[]): void {
  const file = join(dir, "piece.json");
  const piece = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const { title, description, credits, sources, page, fill, tick, frame, events, inputs, seed, params, ...rest } = piece;
  if (Object.keys(rest).length) issues.push("unmapped piece.json fields: " + Object.keys(rest).join(", "));
  Object.assign(manifest, { ...(title && { title }), ...(description && { description }), ...(credits && { credits }), ...(sources && { sources }) });
  if (fill !== undefined || page !== undefined) manifest.hosts!.gallery = { fill, page };
  const script = inputs ?? events;
  if (script !== undefined && (typeof script !== "string" || !/^[^/\\]+\.json$/.test(script))) throw new Error("piece inputs must be a sibling JSON file");
  if (existsSync(file)) {
    const moment = { inputs: script?.replace(/events\.json$/, "inputs.json"), seed, params, at: timed ? tick ?? frame : undefined };
    manifest.moments = { preview: moment };
    manifest.preview = "preview";
  }
  for (const name of readdirSync(dir)) {
    if (name !== script && !/(^|[-.])events\.json$/.test(name)) continue;
    const dst = name.replace(/events\.json$/, "inputs.json");
    if (dst !== name && existsSync(join(dir, dst))) throw new Error(dst + " already exists");
    if (dst === SVG_INFO || dst === "piece.json" || dst === MANIFEST) throw new Error("invalid inputs file: " + dst);
    const list = JSON.parse(readFileSync(join(dir, name), "utf8"));
    if (!Array.isArray(list)) throw new Error(name + " must contain an inputs array");
    if (!timed) list.sort((a, b) => (a.tick ?? a.frame ?? -1) - (b.tick ?? b.frame ?? -1));
    if (!timed && list.some(i => i.type === "mousepath" && (i.frames || i.ticks))) issues.push(name + ": expand interpolated mousepaths before removing time");
    const converted = list.map(({ frame, frames, tick, type, ...input }) => ({
      ...input, type: type === "trigger" ? "button" : type,
      ...(timed && { tick: tick ?? frame, ticks: frames ?? input.ticks }),
    }));
    writeFileSync(join(dir, dst), JSON.stringify(converted, null, 2) + "\n");
    changed.add(dst);
    if (dst !== name) retired.add(name);
  }
}

export async function migrate(dir: string, write: boolean) {
  const lines = [`${write ? "Migration" : "Dry run"}: ${dir}`];
  const scratch = mkdtempSync(join(tmpdir(), "codapple-migrate-"));
  const result = (ok: boolean, message: string) => ({ ok, report: [...lines, message].join("\n") });
  try {
    if (existsSync(join(dir, MANIFEST))) {
      if (!existsSync(join(dir, FIGURE_FILE))) throw new Error("dapple.json exists without figure.ts");
      return result(true, "Already a figure. Nothing changed.");
    }
    if (!lstatSync(join(dir, SVG_INFO)).isFile()) throw new Error("expected a regular work.json");
    const info = readInfo(dir);
    if (info.medium === "svg") return result(true, "Standalone drawing.svg. No conversion needed.");
    if (existsSync(join(dir, FIGURE_FILE))) throw new Error("figure.ts already exists");
    const changed = new Set<string>();
    const retired = new Set([old, SVG_INFO, "piece.json"]);
    const issues: string[] = [];
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!/\.(ts|json|png|jpe?g|webp)$/i.test(f.name)) continue;
      if (!f.isFile()) throw new Error("expected a regular file: " + f.name);
      copyFileSync(join(dir, f.name), join(scratch, f.name));
    }
    const entry = join(scratch, FIGURE_FILE);
    copyFileSync(join(scratch, old), entry);
    const before = await checkSketchTypes([entry]);
    const hints = new Set(before.flatMap(e => e.message.split("\n").filter(line => /renamed|removed|instead|degrees/.test(line))));
    lines.push(`Dapple reported ${before.length} diagnostics before migration.`, ...[...hints].slice(0, 6));
    for (const name of readdirSync(scratch)) {
      if (name === old || (name !== FIGURE_FILE && !name.endsWith("-tea.ts"))) continue;
      const path = join(scratch, name);
      const source = readFileSync(path, "utf8");
      const next = convertSource(name, source, name === FIGURE_FILE, issues);
      if (source !== next) {
        writeFileSync(path, next);
        changed.add(name);
      }
    }
    const errors = await checkSketchTypes([entry]);
    for (const e of errors) issues.push(formatSketchTypeError(e, scratch));
    if (errors.length) return result(false, [...issues, "Cannot convert safely. Nothing changed."].join("\n"));
    await figureManifest(entry);
    const manifest = { ...manifestAt(scratch), ...newManifest(info) };
    if (manifest.size?.width !== info.width || manifest.size.height !== info.height) issues.push("logical size differs from work.json: check the coordinates of existing marks");
    convertPiece(scratch, manifest, manifest.accepts?.time !== "none", changed, retired, issues);
    writeManifest(scratch, manifest);
    await figureManifest(entry);
    // Exercise the converted recipes on CPU. An SVG omission calls for
    // the automatic GPU fallback, never implicit acceptance of missing art.
    writeManifest(scratch, { ...manifest, renderers: { checked: ["svg"] } });
    try {
      await figureManifest(entry, { check: true });
      lines.push("SVG check passed for the migrated moments.");
    } catch (e) {
      if (!(e instanceof Error && e.name === "CliError" && e.message.includes(" unsupported in SVG."))) throw e;
      lines.push(e.message + " Verify on GPU before accepting.");
    }
    writeManifest(scratch, manifest);
    await figureManifest(entry, { check: true });
    changed.add(MANIFEST);
    if (!existsSync(join(dir, JOURNAL_FILE))) {
      writeFileSync(join(scratch, JOURNAL_FILE), "");
      changed.add(JOURNAL_FILE);
    }
    lines.push(`Plan: ${[...changed].join(", ")}. accepts: ${JSON.stringify(manifest.accepts)}`);
    if (issues.length) return result(false, [...issues, "Review required. Nothing changed."].join("\n"));
    if (!write) return result(true, "Type and manifest checks passed. Nothing changed. Use --write to install.");
    const local = join(dir, LOCAL_DIR);
    if (existsSync(local) && !lstatSync(local).isDirectory()) throw new Error("expected .codapple to be a directory");
    const backup = mkdtempSync(join(localDir(dir), "before-migration-"));
    const saved: string[] = [];
    const installed: string[] = [];
    try {
      for (const name of [...retired, ...changed]) {
        if (!existsSync(join(dir, name))) continue;
        renameSync(join(dir, name), join(backup, name));
        saved.push(name);
      }
      for (const name of changed) {
        copyFileSync(join(scratch, name), join(dir, name));
        installed.push(name);
      }
      // Dependency paths in the digest are relative to the installed entry.
      await figureManifest(join(dir, FIGURE_FILE));
    } catch (error) {
      for (const name of installed) rmSync(join(dir, name));
      for (const name of saved) renameSync(join(backup, name), join(dir, name));
      throw error;
    }
    return result(true, `Converted. Originals in ${backup}. Review a render before committing.`);
  } catch (e) {
    return result(false, "Could not convert: " + String(e));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
