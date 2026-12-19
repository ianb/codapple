// A studio's drawings, managed: listing, making, moving, copying, renaming,
// removing, and passing a request to a drawing's own agent. Each change is a
// commit in the studio's repository, so any of it can be undone with git. The
// studio agent reaches these through `codapple studio …`; while the studio is
// served they run in the server (which first closes a drawing it is moving or
// removing), otherwise right here. Nothing here holds state between calls.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import type { Medium, WorkInfo } from "../shared/work.js";
import { mediumOf, MEDIUMS } from "../shared/work.js";
import { KINDS, kindOf } from "../shared/kinds.js";
import { CHAT_THREAD, openThreads, plainText, threads, transition } from "../shared/journal.js";
import { MANIFEST } from "./figure.js";
import { appendEntry, initWork, JOURNAL_FILE, LOCAL_DIR, newId, readInfo, readJournal, isWork, writeInfo, WorkError } from "./work.js";

const KINDS_DIR = fileURLToPath(new URL("../kinds/", import.meta.url));

function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A drawing as the studio lists it. `path` is its folder from the studio's root, with / between parts. */
export type StudioWork = { path: string; info: WorkInfo; changed: string | null; open: number; waiting: number };

/**
 * The studio's drawings, newest change first. A drawing is a folder with a
 * dapple.json or SVG work.json; other folders are groups (or anything else) and are looked
 * through. A drawing's own folder is not looked into: drawings do not nest.
 */
export function listWorks(studio: string, onUnreadable?: (path: string, error: unknown) => void): StudioWork[] {
  const out: StudioWork[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith(".") || e.name === "node_modules") continue;
      const d = join(dir, e.name);
      if (!isWork(d)) {
        walk(d);
        continue;
      }
      try {
        out.push(describe(studio, d));
      } catch (error) {
        // The live studio can retry a partial write on the next scan. CLI
        // callers still need an error instead of an incomplete inventory.
        if (!onUnreadable) throw error;
        onUnreadable(relative(studio, d), error);
      }
    }
  };
  walk(studio);
  return out.sort((a, b) => (b.changed ?? "").localeCompare(a.changed ?? ""));
}

function describe(studio: string, dir: string): StudioWork {
  let changed: string | null = null;
  try {
    changed = git(dir, ["log", "-1", "--format=%aI", "--", "."]) || null;
  } catch {}
  const journal = join(dir, JOURNAL_FILE);
  const touched = existsSync(journal) ? statSync(journal).mtime.toISOString() : null;
  const all = threads(readJournal(dir));
  return {
    path: relative(studio, dir).split(sep).join("/"),
    info: readInfo(dir),
    changed: [changed, touched].filter((x) => x !== null).sort().at(-1) ?? null,
    open: openThreads(readJournal(dir)).length,
    // Threads where the agent has answered and the person has not looked yet.
    waiting: [...all.values()].filter((t) => t.state === "done" || t.state === "question").length,
  };
}

/** Check a drawing path: lowercase words with dashes, / between folders, inside the studio, not inside another drawing. */
export function checkPath(studio: string, path: string): string {
  if (!/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/.test(path)) throw new WorkError(`"${path}" is not a drawing path: lowercase letters, digits and dashes, with / between folders`);
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    if (isWork(join(studio, ...parts.slice(0, i)))) throw new WorkError(`${parts.slice(0, i).join("/")} is a drawing: drawings do not go inside drawings`);
  }
  return join(studio, ...parts);
}

function needWork(studio: string, path: string): string {
  const dir = checkPath(studio, path);
  if (!isWork(dir)) throw new WorkError(`no drawing at ${path}`);
  if (mediumOf(readInfo(dir)) === "dapple" && !existsSync(join(dir, MANIFEST))) throw new WorkError(`Review codapple migrate ${path} before changing this work`);
  return dir;
}

function needFree(studio: string, path: string): string {
  const dir = checkPath(studio, path);
  if (existsSync(dir)) throw new WorkError(`${path} already exists`);
  return dir;
}

/** Commit some of the studio's paths (and its own journal), as one change. */
function commit(studio: string, message: string, paths: string[]): string {
  const all = [...paths, ...(existsSync(join(studio, JOURNAL_FILE)) ? [JOURNAL_FILE] : [])];
  // A path that is gone (moved or removed) is already staged as such: only the ones there now are added.
  const here = all.filter((p) => existsSync(join(studio, p)));
  if (here.length > 0) git(studio, ["add", "-A", "--", ...here]);
  const under = (f: string): boolean => all.some((p) => f === p || f.startsWith(`${p}/`));
  const staged = git(studio, ["diff", "--cached", "--name-only", "--no-renames"]).split("\n").filter((f) => f !== "" && under(f));
  if (staged.length > 0) git(studio, ["commit", "-q", "-m", message, "--", ...staged]);
  return git(studio, ["rev-parse", "--short", "HEAD"]);
}

/** A folder name from a title: lowercase words joined by dashes. */
export function slug(title: string): string {
  return title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "drawing";
}

/** A free path for a title in a folder (the root when ""), numbered if taken. */
export function freePath(studio: string, title: string, folder = ""): string {
  const stem = `${folder === "" ? "" : `${folder}/`}${slug(title)}`;
  for (let n = 1; ; n++) {
    const p = n === 1 ? stem : `${stem}-${n}`;
    if (!existsSync(join(studio, ...p.split("/")))) return p;
  }
}

export type NewWork = { title: string; medium: Medium; kind?: string; intention?: string; size?: [number, number] };

/** Make a drawing. Its intention, if any, is its first message: its own agent starts on it. */
export function newWork(studio: string, path: string, w: NewWork): string {
  const dir = needFree(studio, path);
  const kind = kindOf(w.kind ?? "map");
  const [width, height] = w.size ?? kind.size;
  // The studio agent wrote the intention, from what the person told it: it is labelled as its words.
  initWork(dir, { kind: kind.id, medium: w.medium, title: w.title, intention: (w.intention ?? "").trim(), width, height }, { via: "studio" });
  return path;
}

/** Move (or rename the folder of) a drawing; its history follows it. */
export function moveWork(studio: string, from: string, to: string): string {
  const src = needWork(studio, from);
  const dst = needFree(studio, to);
  mkdirSync(dirname(dst), { recursive: true });
  git(studio, ["mv", from, to]);
  // Untracked files (renders, logs, the session) come along.
  if (existsSync(src)) {
    cpSync(src, dst, { recursive: true });
    rmSync(src, { recursive: true, force: true });
  }
  const info = readInfo(dst);
  writeInfo(dst, { ...info, formerly: [...(info.formerly ?? []), from] });
  return commit(studio, `move ${from} to ${to}`, [from, to]);
}

/** Copy a drawing as the start of a new one: its files, not its conversation or history. */
export function copyWork(studio: string, from: string, to: string, title?: string): string {
  const src = needWork(studio, from);
  const dst = needFree(studio, to);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true, filter: (f) => !relative(src, f).startsWith(LOCAL_DIR) });
  writeFileSync(join(dst, JOURNAL_FILE), "");
  const { formerly: _, ...info } = readInfo(src);
  writeInfo(dst, { ...info, title: title ?? `${info.title} (copy)`, intention: "" });
  return commit(studio, `copy ${from} to ${to}`, [to]);
}

export function renameWork(studio: string, path: string, title: string): string {
  const dir = needWork(studio, path);
  writeInfo(dir, { ...readInfo(dir), title });
  return commit(studio, `rename ${path}: "${title}"`, [path]);
}

/** Remove a drawing. It stays in the studio's git history, so it can be brought back. */
export function removeWork(studio: string, path: string): string {
  const dir = needWork(studio, path);
  git(studio, ["rm", "-r", "-q", "--", path]);
  rmSync(dir, { recursive: true, force: true });
  return commit(studio, `remove ${path}`, [path]);
}

/** Pass a request to a drawing's own agent: a new thread there, marked as from the studio agent. Returns the thread. */
export function tellWork(studio: string, path: string, text: string): string {
  const dir = needWork(studio, path);
  const thread = newId("t");
  appendEntry(dir, { type: "message", id: newId("m"), thread, by: "person", parts: [{ text }], marks: [], via: "studio" });
  return thread;
}

/** A kind's starter figure: what a new drawing of that kind begins as. */
export function template(kind: string): string {
  return readFileSync(join(KINDS_DIR, kindOf(kind).id, "figure.ts"), "utf8");
}

export function kindList(): string {
  return Object.values(KINDS)
    .map((k) => `${k.id}: ${k.title}, ${k.size[0]}×${k.size[1]}; paint layers ${k.layers.map((l) => l.id).join(", ")}`)
    .join("\n");
}

/** Which drawings a studio command changes: the server closes them first. */
export function touches(args: readonly string[]): string[] {
  const [op, a, b] = args;
  switch (op) {
    case "mv":
    case "move":
      return [a, b].filter((x): x is string => x !== undefined);
    case "rm":
    case "remove":
      return a === undefined ? [] : [a];
    default:
      return [];
  }
}

export const STUDIO_USAGE = `codapple studio <command>: the studio agent's commands, run in the studio folder
  list                          the drawings: path, title, kind, threads waiting on their agents
  new <title> --medium dapple|svg [--path p] [--kind k] [--intention text]
                                make a drawing (path from the title unless given; folders are groups). Its
                                intention is its first message: the drawing's own agent starts on it
  tell <path> <text>            ask a drawing's own agent for something (a new thread there)
  mv <from> <to>                move a drawing (into a group folder, or a new name); history follows
  cp <from> <to> [--title t]    copy a drawing's files as the start of a new one
  rename <path> <title>         change a drawing's title
  rm <path>                     remove a drawing (it stays in git history)
  kinds                         the kinds of drawing and their paint layers
  template <kind>               the starter figure a new drawing of that kind begins as
  chat                          the conversation with the person
  say <text>                    say something to the person and keep working
  reply <text>                  answer the person; ends your turn`;

/** Run a studio command; returns what to print. Paths are from the studio's root. */
export function runStudio(studio: string, argv: readonly string[]): string {
  const { values: v, positionals: a } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: { path: { type: "string" }, kind: { type: "string" }, medium: { type: "string" }, intention: { type: "string" }, title: { type: "string" } },
  });
  const [op, ...rest] = a;
  const need = (n: number, what: string): string[] => {
    if (rest.length < n) throw new WorkError(`studio ${op} needs ${what}\n\n${STUDIO_USAGE}`);
    return rest;
  };
  switch (op) {
    case "list": {
      const works = listWorks(studio);
      if (works.length === 0) return "no drawings yet";
      return works.map((w) => `${w.path}  "${w.info.title}"  ${w.info.kind}, ${mediumOf(w.info)}${w.open > 0 ? `  ${w.open} waiting on its agent` : ""}`).join("\n");
    }
    case "new": {
      const title = need(1, "a title").join(" ");
      const path = v.path ?? freePath(studio, title);
      if (v.medium === undefined || !(MEDIUMS as readonly string[]).includes(v.medium)) throw new WorkError(`new needs --medium ${MEDIUMS.join("|")}: a still or interactive Dapple figure, or a standalone SVG file`);
      newWork(studio, path, { title, medium: v.medium as Medium, ...(v.kind === undefined ? {} : { kind: v.kind }), ...(v.intention === undefined ? {} : { intention: v.intention }) });
      return `made ${path}${v.intention === undefined ? "" : " (its agent starts on the intention)"}`;
    }
    case "tell": {
      const [path, ...text] = need(2, "a drawing path and what to ask");
      return `told ${path} (thread ${tellWork(studio, path!, text.join(" "))})`;
    }
    case "mv":
    case "move": {
      const [from, to] = need(2, "from and to");
      return `moved ${from} to ${to} (${moveWork(studio, from!, to!)})`;
    }
    case "cp":
    case "copy": {
      const [from, to] = need(2, "from and to");
      return `copied ${from} to ${to} (${copyWork(studio, from!, to!, v.title)})`;
    }
    case "rename": {
      const [path, ...title] = need(2, "a drawing path and a title");
      return `renamed ${path} (${renameWork(studio, path!, title.join(" "))})`;
    }
    case "rm":
    case "remove": {
      const [path] = need(1, "a drawing path");
      return `removed ${path} (${removeWork(studio, path!)}; git can bring it back)`;
    }
    case "kinds":
      return kindList();
    case "template":
      return template(need(1, "a kind")[0]!);
    case "chat":
      return (threads(readJournal(studio)).get(CHAT_THREAD)?.messages ?? []).map((m) => `${m.by === "person" ? "person" : "you"}: ${plainText(m)}`).join("\n") || "(nothing said yet)";
    case "say":
    case "reply": {
      const text = need(1, "text").join(" ");
      appendEntry(studio, { type: "message", id: newId("m"), thread: CHAT_THREAD, by: "agent", parts: [{ text }], marks: [] });
      const t = threads(readJournal(studio)).get(CHAT_THREAD);
      if (op === "reply" && t !== undefined && (t.state === "open" || t.state === "working")) {
        appendEntry(studio, { type: "state", thread: CHAT_THREAD, by: "agent", action: "done", to: transition(t, "done", "agent") });
      }
      return op === "reply" ? "replied" : "said";
    }
    default:
      throw new WorkError(`unknown studio command "${op ?? ""}"\n\n${STUDIO_USAGE}`);
  }
}
