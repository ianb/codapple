// A work on disk: one picture's folder and its own git repository (DESIGN.md,
// "A work is a folder"). Finding, creating, reading and writing it. Both the
// server and the CLI use this module; nothing here holds state between calls,
// so either side can act on the folder at any time.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import type { Entry, NewEntry, Thread } from "../shared/journal.js";
import { parseJournal, threads } from "../shared/journal.js";
import type { WorkInfo } from "../shared/work.js";
import { drawingFile, mediumOf } from "../shared/work.js";
import { MANIFEST, manifestAt, newManifest, refreshManifest, writeManifest } from "./figure.js";
import { svgStarter } from "./svg.js";
import { kindOf } from "../shared/kinds.js";

export const SVG_INFO = "work.json";
export function isWork(dir: string): boolean {
  return existsSync(join(dir, SVG_INFO)) || (existsSync(join(dir, MANIFEST)) && existsSync(join(dir, JOURNAL_FILE)));
}
export const JOURNAL_FILE = "journal.jsonl";
export const FIGURE_FILE = "figure.ts";
/** Logs, caches and renders: ignored by the work's git. */
export const LOCAL_DIR = ".codapple";

const KINDS_DIR = fileURLToPath(new URL("../kinds/", import.meta.url));

export class WorkError extends Error {
  override name = "WorkError";
}

export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

/** The work containing `from`: the nearest folder upward that holds a figure or a standalone SVG work. */
export function findWork(from: string): string {
  let dir = resolve(from);
  for (;;) {
    if (isWork(dir)) return dir;
    const up = dirname(dir);
    if (up === dir) throw new WorkError(`not in a work: no codapple work in ${resolve(from)} or above (codapple init makes one)`);
    dir = up;
  }
}

function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** The pathspecs of a work's history: its folder, and in a studio the folders it was moved from. */
function scopes(dir: string): string[] {
  let formerly: string[] = [];
  try {
    formerly = readInfo(dir).formerly ?? [];
  } catch {}
  return [".", ...formerly.map((p) => `:(top)${p}`)];
}

// A work is a folder in a git repository: its own, or a studio's, shared with
// other works. Every git command here is scoped to the work's folder ("."), so
// works in one repository keep separate histories.

/** The work's latest commit (the newest that touched its folder), or null before the first. */
export function headCommit(dir: string): string | null {
  try {
    const sha = git(dir, ["log", "-1", "--format=%H", "--", ...scopes(dir)]);
    return sha === "" ? null : sha;
  } catch {
    return null;
  }
}

export const STUDIO_FILE = "studio.json";

/** The studio a folder is in (the nearest folder above with a studio.json), or null. */
export function studioOf(dir: string): string | null {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, STUDIO_FILE))) return d;
    if (dirname(d) === d) return null;
  }
}

/** Make a studio: a folder of works sharing one git repository. */
export function initStudio(dir: string, title: string): string {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });
  if (!existsSync(join(root, STUDIO_FILE))) writeFileSync(join(root, STUDIO_FILE), `${JSON.stringify({ title }, null, 2)}\n`);
  // Instructions for every drawing's agent: Codex reads AGENTS.md from the repository root down, Claude Code reads CLAUDE.md in folders above.
  if (!existsSync(join(root, "AGENTS.md"))) writeFileSync(join(root, "AGENTS.md"), STUDIO_AGENTS(title));
  if (!existsSync(join(root, "CLAUDE.md"))) writeFileSync(join(root, "CLAUDE.md"), "@AGENTS.md\n");
  if (!existsSync(join(root, ".gitignore"))) writeFileSync(join(root, ".gitignore"), `${LOCAL_DIR}/\n`);
  if (!existsSync(join(root, ".git"))) git(root, ["init", "-q", "-b", "main"]);
  const files = [STUDIO_FILE, "AGENTS.md", "CLAUDE.md", ".gitignore"];
  git(root, ["add", "--", ...files]);
  if (git(root, ["diff", "--cached", "--name-only", "--", ...files]) !== "") git(root, ["commit", "-q", "-m", `studio: "${title}"`, "--", ...files]);
  return root;
}

const STUDIO_AGENTS = (title: string): string => `# ${title}

A codapple studio: each folder here with dapple.json or a standalone SVG work.json is one drawing, with its
own agent session. This file is for instructions every drawing's agent
follows: a house style, recurring places and names, things to avoid. Edit it
freely; the agents read it at the start of each session.

Other drawings are the sibling folders: read them for reference (their
figure.ts, their journal.jsonl), but change only the drawing you are
working on.
`;


/** The person's files: the work's info. The agent's commits leave them out. (Paint is not a file: it is in messages.) */
export const PERSON_PATHS = [SVG_INFO];

/**
 * Commit some of the work's files (pathspecs; default all) and the journal;
 * returns the new HEAD (the old one when nothing changed). A paint save and
 * two commits can meet on git's index lock: wait and try again.
 */
export function commitPaths(dir: string, message: string, paths: readonly string[] = ["."]): string | null {
  for (let attempt = 0; ; attempt++) {
    try {
      git(dir, ["add", "-A", "--", ...paths, JOURNAL_FILE]);
      // Only this work's staged files: another work in the same repository may be mid-commit.
      const staged = git(dir, ["diff", "--cached", "--name-only", "--no-renames", "--relative", "--", "."]).split("\n").filter((f) => f !== "");
      if (staged.length > 0) git(dir, ["commit", "-q", "-m", message, "--", ...staged]);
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
  const out = git(dir, ["log", `-${limit}`, "--format=%H%x09%aI%x09%s", "--", ...scopes(dir)]);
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
 * and JSON files (not assets, nor the journal), so the figure it had can be
 * built again. Returns the files written.
 */
export function codeAt(dir: string, commit: string, into: string): string[] {
  // Where the work was at that commit: its folder now, or one it was moved from (paths from the repository's root).
  const here = git(dir, ["rev-parse", "--show-prefix"]);
  const formerly = scopes(dir).slice(1).map((p) => `${p.slice(":(top)".length)}/`);
  for (const at of [here, ...formerly]) {
    // (ls-tree matches no magic pathspec for the repository's root: a work at the root lists the whole tree.)
    const listed = git(dir, ["ls-tree", "-r", "--name-only", "--full-name", commit, ...(at === "" ? [] : ["--", `:(top)${at}`])]).split("\n").filter((f) => f !== "");
    if (listed.length === 0) continue;
    const files = listed.map((f) => f.slice(at.length)).filter((f) => /\.(ts|tsx|js|mjs|json|svg|png|webp|jpe?g)$/.test(f) && !f.startsWith("assets/") && !f.startsWith(".codapple/"));
    for (const f of files) {
      const out = join(into, f);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, execFileSync("git", ["show", `${commit}:${at}${f}`], { cwd: dir, maxBuffer: 64 * 1024 * 1024 }));
    }
    return files;
  }
  return [];
}

export function fileAt(dir: string, commit: string, path: string): string | null {
  try {
    return git(dir, ["show", `${commit}:./${path}`]);
  } catch {
    return null;
  }
}

export function readInfo(dir: string): WorkInfo {
  if (!existsSync(join(dir, MANIFEST))) return JSON.parse(readFileSync(join(dir, SVG_INFO), "utf8")) as WorkInfo;
  const { title, size, hosts } = manifestAt(dir);
  const host = hosts?.codapple as Pick<WorkInfo, "kind" | "intention" | "formerly"> | undefined;
  if (!host?.kind || typeof host.intention !== "string" || !size || !title) throw new WorkError(`${dir}: dapple.json needs title, size and hosts.codapple with kind and intention`);
  return { ...host, title, ...size, medium: "dapple" };
}

/** Only the title and host data are editable here. Dapple generates size from figure.ts. */
export function writeInfo(dir: string, info: WorkInfo): void {
  if (mediumOf(info) === "svg") {
    writeFileSync(join(dir, SVG_INFO), JSON.stringify(info, null, 2) + "\n");
    return;
  }
  const manifest = manifestAt(dir);
  const { title, kind, intention, formerly } = info;
  writeManifest(dir, { ...manifest, title, hosts: { ...manifest.hosts, codapple: {
    ...(manifest.hosts?.codapple as object), kind, intention, formerly,
  } } });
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

/**
 * Make a new work in `dir`: metadata, its drawing file (the kind's starter figure, or a blank SVG, sized to the work),
 * an empty journal whose first message is the person's intention, and a first
 * commit.
 */
export function initWork(dir: string, info: WorkInfo, opts: { via?: "studio" } = {}): string {
  const root = resolve(dir);
  if ([MANIFEST, FIGURE_FILE, SVG_INFO, JOURNAL_FILE, "drawing.svg"].some(name => existsSync(join(root, name)))) throw new WorkError(`${root} already holds a work`);
  // Drawings do not nest: a drawing's folder is its own, and a studio does not look inside it.
  for (let up = dirname(root); up !== dirname(up); up = dirname(up)) {
    if (isWork(up)) throw new WorkError(`${up} is a drawing: drawings do not go inside drawings`);
  }
  const kind = kindOf(info.kind);
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "assets", ".keep"), "");
  writeFileSync(join(root, ".gitignore"), `${LOCAL_DIR}/\n`);
  const medium = mediumOf(info);
  if (medium === "svg") {
    writeInfo(root, info);
    writeFileSync(join(root, drawingFile("svg")), svgStarter(kind, info.width, info.height));
  } else {
    const starter = readFileSync(join(KINDS_DIR, kind.id, "figure.ts"), "utf8");
    writeFileSync(join(root, FIGURE_FILE), starter.replace(/^const WORK = .*$/m, `const WORK = { width: ${info.width}, height: ${info.height} };`));
    writeManifest(root, newManifest(info));
    refreshManifest(root);
  }
  // isWork recognizes a Dapple drawing as soon as it has both files. Publish
  // the journal only after refreshManifest has generated the drawing's size.
  writeFileSync(join(root, JOURNAL_FILE), "");
  // In a studio the repository is the studio's; a work on its own gets one.
  if (studioOf(root) === null && !existsSync(join(root, ".git"))) git(root, ["init", "-q", "-b", "main"]);
  const commit = commitPaths(root, `init: ${kind.title.toLowerCase()}${medium === "svg" ? " (SVG)" : ""}, "${info.title}"`);
  if (info.intention.trim() !== "") {
    // Typed by the person (codapple init), or written for them by the studio agent: said which.
    appendEntry(root, { type: "message", id: newId("m"), thread: newId("t"), by: "person", parts: [{ text: info.intention }], marks: [], ...(opts.via === undefined ? {} : { via: opts.via }) }, { commit });
  }
  return root;
}

export function localDir(dir: string, ...sub: string[]): string {
  const path = join(dir, LOCAL_DIR, ...sub);
  mkdirSync(path, { recursive: true });
  return path;
}
