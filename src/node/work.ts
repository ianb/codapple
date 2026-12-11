// A work on disk: one picture's folder and its own git repository (DESIGN.md,
// "A work is a folder"). Finding, creating, reading and writing it. Both the
// server and the CLI use this module; nothing here holds state between calls,
// so either side can act on the folder at any time.
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import type { Entry, NewEntry, Thread } from "../shared/journal.js";
import { parseJournal, threads } from "../shared/journal.js";
import type { Paint, WorkInfo } from "../shared/work.js";
import { EMPTY_PAINT } from "../shared/work.js";
import { kindOf } from "../shared/kinds.js";

export const WORK_FILE = "work.json";
export const JOURNAL_FILE = "journal.jsonl";
export const PAINT_FILE = "paint/paint.json";
/** The paint as a sketch module, regenerated on every paint save; the sketch imports it. */
export const PAINT_MODULE = "paint-tea.ts";
export const SKETCH_FILE = "sketch-tea.ts";
/** Logs, caches and renders: ignored by the work's git. */
export const LOCAL_DIR = ".codapple";

const KINDS_DIR = fileURLToPath(new URL("../kinds/", import.meta.url));

export class WorkError extends Error {
  override name = "WorkError";
}

export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

/** The work containing `from`: the nearest folder upward that holds work.json. */
export function findWork(from: string): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, WORK_FILE))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new WorkError(`not in a work: no ${WORK_FILE} in ${resolve(from)} or above (codapple init makes one)`);
    dir = up;
  }
}

function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** The work's HEAD commit, or null before the first commit. */
export function headCommit(dir: string): string | null {
  try {
    return git(dir, ["rev-parse", "HEAD"]);
  } catch {
    return null;
  }
}

/** The person's files: the paint and what is made from it. The agent's commits leave them out; paint commits hold only them. */
export const PERSON_PATHS = ["paint", "paint-tea.ts", "work.json"];

/**
 * Commit some of the work's files (pathspecs; default all) and the journal;
 * returns the new HEAD (the old one when nothing changed). A paint save and
 * an agent's done can meet on git's index lock: wait and try again.
 */
export function commitPaths(dir: string, message: string, paths: readonly string[] = ["."]): string | null {
  for (let attempt = 0; ; attempt++) {
    try {
      git(dir, ["add", "-A", "--", ...paths, JOURNAL_FILE]);
      if (git(dir, ["diff", "--cached", "--name-only"]) !== "") git(dir, ["commit", "-q", "-m", message]);
      return headCommit(dir);
    } catch (e) {
      if (attempt >= 20 || !String(e).includes("index.lock")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

/** The agent's work: everything but the person's files. */
export const AGENT_PATHS = [".", ...PERSON_PATHS.map((p) => `:!${p}`)];

/**
 * The journal as of a commit. Each entry carries the HEAD it was written
 * under, so the journal then is the current one up to the last entry that
 * names that commit (or one of its ancestors, when none names it).
 */
export function journalAt(dir: string, sha: string): Entry[] {
  const entries = readJournal(dir);
  const full = git(dir, ["rev-parse", sha]);
  const known = new Set(git(dir, ["rev-list", full]).split("\n"));
  let end = 0;
  entries.forEach((e, i) => {
    if (e.commit !== null && e.commit !== undefined && known.has(e.commit)) end = i + 1;
  });
  return entries.slice(0, end);
}

export type Commit = { sha: string; at: string; subject: string };

/** The work's history, newest first. */
export function history(dir: string, limit = 200): Commit[] {
  if (headCommit(dir) === null) return [];
  const out = git(dir, ["log", `-${limit}`, "--format=%H%x09%aI%x09%s"]);
  return out
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => {
      const [sha, at, ...subject] = l.split("\t");
      return { sha: sha!, at: at!, subject: subject.join("\t") };
    });
}

/** A file's text as of a commit. */
/**
 * The work's code as of a commit, written into `into`: its TypeScript, script
 * and JSON files (not assets, nor the journal), so the sketch it had can be
 * built again. Returns the files written.
 */
export function codeAt(dir: string, commit: string, into: string): string[] {
  const files = git(dir, ["ls-tree", "-r", "--name-only", commit])
    .split("\n")
    .filter((f) => /\.(ts|tsx|js|mjs|json)$/.test(f) && !f.startsWith("assets/") && !f.startsWith(".codapple/"));
  for (const f of files) {
    const out = join(into, f);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, execFileSync("git", ["show", `${commit}:${f}`], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }));
  }
  return files;
}

export function fileAt(dir: string, commit: string, path: string): string | null {
  try {
    return git(dir, ["show", `${commit}:${path}`]);
  } catch {
    return null;
  }
}

export function readInfo(dir: string): WorkInfo {
  return JSON.parse(readFileSync(join(dir, WORK_FILE), "utf8")) as WorkInfo;
}

export function readJournal(dir: string): Entry[] {
  const path = join(dir, JOURNAL_FILE);
  return existsSync(path) ? parseJournal(readFileSync(path, "utf8")) : [];
}

export function readThreads(dir: string): Map<string, Thread> {
  return threads(readJournal(dir));
}

/** Append one entry as one line, stamped with the time and HEAD. A small append is atomic on a local file system. */
export function appendEntry(dir: string, entry: NewEntry, opts: { commit?: string | null; now?: Date } = {}): Entry {
  const full = { at: (opts.now ?? new Date()).toISOString(), commit: opts.commit === undefined ? headCommit(dir) : opts.commit, ...entry } as Entry;
  appendFileSync(join(dir, JOURNAL_FILE), `${JSON.stringify(full)}\n`);
  return full;
}

export function readPaint(dir: string): Paint {
  const path = join(dir, PAINT_FILE);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Paint) : EMPTY_PAINT;
}

/** Write the paint and its sketch module, paint-tea.ts, which the sketch imports. */
export function writePaint(dir: string, paint: Paint): void {
  mkdirSync(join(dir, "paint"), { recursive: true });
  writeFileSync(join(dir, PAINT_FILE), `${JSON.stringify(paint)}\n`);
  writeFileSync(join(dir, PAINT_MODULE), paintModule(readInfo(dir), paint));
}

/** paint-tea.ts: the work's info and paint as constants a TEA sketch can import. Generated; never edit it. */
export function paintModule(info: WorkInfo, paint: Paint): string {
  return [
    "// Generated by codapple from work.json and paint/paint.json on every paint save: do not edit.",
    "// The person's paint: rough intent, in work units (0..WORK.width, 0..WORK.height).",
    "export type Vec2 = [number, number];",
    "export type Stroke = { id: string; erase?: boolean; size: number; points: Vec2[] };",
    "export type Label = { id: string; text: string; at: Vec2; area?: Vec2[] };",
    `export const WORK = ${JSON.stringify({ kind: info.kind, title: info.title, width: info.width, height: info.height })} as const;`,
    `export const LAYERS: Readonly<Record<string, readonly Stroke[]>> = ${JSON.stringify(paint.layers)};`,
    `export const LABELS: readonly Label[] = ${JSON.stringify(paint.labels)};`,
    "",
  ].join("\n");
}

/**
 * Make a new work in `dir`: work.json, the kind's starter sketch, empty paint,
 * an empty journal whose first message is the person's intention, and a first
 * commit.
 */
export function initWork(dir: string, info: WorkInfo): string {
  const root = resolve(dir);
  if (existsSync(join(root, WORK_FILE))) throw new WorkError(`${root} already holds a work`);
  const kind = kindOf(info.kind);
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, WORK_FILE), `${JSON.stringify(info, null, 2)}\n`);
  writeFileSync(join(root, JOURNAL_FILE), "");
  writeFileSync(join(root, "assets", ".keep"), "");
  writeFileSync(join(root, ".gitignore"), `${LOCAL_DIR}/\n`);
  writePaint(root, EMPTY_PAINT);
  copyFileSync(join(KINDS_DIR, kind.id, "starter-tea.ts"), join(root, SKETCH_FILE));
  if (!existsSync(join(root, ".git"))) git(root, ["init", "-q", "-b", "main"]);
  const commit = commitPaths(root, `init: ${kind.title.toLowerCase()}, "${info.title}"`);
  if (info.intention.trim() !== "") {
    appendEntry(root, { type: "message", id: newId("m"), thread: newId("t"), by: "person", parts: [{ text: info.intention }], marks: [] }, { commit });
  }
  return root;
}

export function localDir(dir: string, ...sub: string[]): string {
  const path = join(dir, LOCAL_DIR, ...sub);
  mkdirSync(path, { recursive: true });
  return path;
}
