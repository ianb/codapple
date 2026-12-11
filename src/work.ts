// A work: one picture's folder, its own git repository (DESIGN.md, "A work is
// a folder"). Finding it, creating it, and committing in it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { JOURNAL_FILE } from "./journal.js";

export const WORK_FILE = "work.json";

export type WorkInfo = { kind: string; width: number; height: number; notes: string };

export class WorkError extends Error {}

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

/** Commit everything in the work; returns the new HEAD, or the old one when nothing changed. */
export function commitAll(dir: string, message: string): string | null {
  git(dir, ["add", "-A"]);
  const staged = git(dir, ["diff", "--cached", "--name-only"]);
  if (staged !== "") git(dir, ["commit", "-q", "-m", message]);
  return headCommit(dir);
}

/** Make a new work in `dir` (which must not hold one): work.json, an empty journal, paint/ and assets/, and a first commit. */
export function initWork(dir: string, info: WorkInfo): string {
  const root = resolve(dir);
  if (existsSync(join(root, WORK_FILE))) throw new WorkError(`${root} already holds a work`);
  mkdirSync(join(root, "paint"), { recursive: true });
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, WORK_FILE), `${JSON.stringify(info, null, 2)}\n`);
  writeFileSync(join(root, JOURNAL_FILE), "");
  writeFileSync(join(root, "paint", ".keep"), "");
  writeFileSync(join(root, "assets", ".keep"), "");
  if (!existsSync(join(root, ".git"))) git(root, ["init", "-q", "-b", "main"]);
  commitAll(root, `init: a ${info.kind}, ${info.width}x${info.height}`);
  return root;
}
