// codapple <command> …: both sides' commands on a work (DESIGN.md). The agent
// uses wait, read, claim, ask, done, decline, say, show and progress; the
// person's commands (init, annotate, reply, answer, accept, reopen) are what
// the page will do, here so a work can be driven from a script.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, watch } from "node:fs";
import { basename, join, relative } from "node:path";
import { parseArgs } from "node:util";
import type { Action, Annotation, NewEntry, Place, Vec2, Who } from "./journal.js";
import { JOURNAL_FILE, JournalError, annotations, appendEntry, newId, readJournal, transition } from "./journal.js";
import { WorkError, commitAll, findWork, headCommit, initWork } from "./work.js";

const USAGE = `usage: codapple <command> [args] [options]

the agent's:
  wait [--timeout s]           block until an annotation is open; print each open one as a JSON line
  read                         the work: paint layers, annotations not resolved, commits since the agent's last done
  claim <id>                   open -> working
  ask <id> <text>              -> question: ask the person something
  done <id> <text>             commit the work, then -> done, naming that commit
  decline <id> <text>          -> declined, saying why
  say <text> [--on id] [--at x,y]
  show <png> [--on id] [--at x,y] [--text t]
  progress <text>              what you are doing now

the person's (the page does these):
  init [dir] [--kind map] [--size 1200x860] [--notes text]
  annotate <text> [--at x,y | --layer name]
  reply <id> <text>
  answer <id> <text>           question -> open
  accept <id>                  done -> resolved
  reopen <id> [text]           done/declined/resolved -> open

  log                          every annotation with its thread`;

class UsageError extends Error {}

function vec(s: string): Vec2 {
  const [x, y, ...rest] = s.split(",").map(Number);
  if (x === undefined || y === undefined || rest.length > 0 || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new UsageError(`--at takes x,y, got "${s}"`);
  }
  return [x, y];
}

function placeOf(v: { at?: string | undefined; layer?: string | undefined }): Place | undefined {
  if (v.at !== undefined) return { kind: "point", at: vec(v.at) };
  if (v.layer !== undefined) return { kind: "layer", layer: v.layer };
  return undefined;
}

function need(args: string[], n: number, what: string): string[] {
  if (args.length < n) throw new UsageError(`expected ${what}`);
  return args;
}

function find(dir: string, id: string): Annotation {
  const a = annotations(readJournal(dir)).get(id);
  if (a === undefined) throw new UsageError(`no annotation ${id}`);
  return a;
}

function placeText(p: Place): string {
  switch (p.kind) {
    case "point":
      return `at ${p.at.join(",")}`;
    case "area":
      return `area of ${p.polygon.length} points`;
    case "layer":
      return `layer ${p.layer}`;
    case "work":
      return "whole work";
  }
}

function openLine(a: Annotation): string {
  const last = a.thread.at(-1);
  return JSON.stringify({ id: a.id, place: a.place, text: a.text, ...(last && last.text !== "" ? { latest: { by: last.by, text: last.text } } : {}) });
}

/** Take an action on an annotation, checked against its lifecycle. `commit` overrides HEAD (done commits first). */
function act(dir: string, id: string, action: Action, by: Who, text: string | undefined, commit?: string | null): void {
  const to = transition(find(dir, id), action, by);
  const entry: NewEntry = { type: "state", by, id, action, to, ...(text !== undefined && text !== "" ? { text } : {}) };
  appendEntry(dir, entry, commit === undefined ? headCommit(dir) : commit);
  console.log(`${id}: ${to}`);
}

function openOnes(dir: string): Annotation[] {
  return [...annotations(readJournal(dir)).values()].filter((a) => a.state === "open");
}

async function wait(dir: string, timeoutS: number | undefined): Promise<void> {
  const ready = (): boolean => {
    const open = openOnes(dir);
    for (const a of open) console.log(openLine(a));
    return open.length > 0;
  };
  if (ready()) return;
  await new Promise<void>((done) => {
    const finish = (): void => {
      watcher.close();
      clearInterval(poll);
      if (timer !== undefined) clearTimeout(timer);
      done();
    };
    const check = (): void => {
      if (ready()) finish();
    };
    // fs.watch can miss events on some systems; the slow poll is the backstop.
    const watcher = watch(join(dir, JOURNAL_FILE), check);
    const poll = setInterval(check, 2000);
    const timer =
      timeoutS === undefined
        ? undefined
        : setTimeout(() => {
            console.log("timeout: nothing open");
            finish();
          }, timeoutS * 1000);
  });
}

function read(dir: string): void {
  const all = [...annotations(readJournal(dir)).values()];
  const paint = existsSync(join(dir, "paint")) ? readdirSync(join(dir, "paint")).filter((f) => !f.startsWith(".")) : [];
  console.log(`work: ${dir}`);
  console.log(`paint: ${paint.length === 0 ? "(none)" : paint.join(", ")}`);
  const lastDone = all
    .map((a) => a.doneCommit)
    .filter((c): c is string => c !== null)
    .at(-1);
  if (lastDone !== undefined) {
    const log = execFileSync("git", ["log", "--oneline", `${lastDone}..HEAD`], { cwd: dir, encoding: "utf8" }).trim();
    console.log(`commits since your last done (${lastDone.slice(0, 7)}): ${log === "" ? "(none)" : `\n${log}`}`);
  }
  const live = all.filter((a) => a.state !== "resolved");
  console.log(`\nannotations not resolved: ${live.length}`);
  for (const a of live) printAnnotation(a);
}

function printAnnotation(a: Annotation): void {
  console.log(`\n${a.id} [${a.state}] ${placeText(a.place)}: ${a.text}`);
  for (const m of a.thread) {
    const head = m.action === undefined ? m.by : `${m.by} ${m.action}`;
    const extra = [m.asset === undefined ? "" : ` (${m.asset})`, m.commit === null ? "" : ` @${m.commit.slice(0, 7)}`].join("");
    console.log(`  ${head}: ${m.text}${extra}`);
  }
}

async function main(argv: string[]): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      at: { type: "string" },
      layer: { type: "string" },
      on: { type: "string" },
      text: { type: "string" },
      timeout: { type: "string" },
      kind: { type: "string" },
      size: { type: "string" },
      notes: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, ...args] = positionals;
  if (command === undefined || v.help === true || command === "help") {
    console.log(USAGE);
    return;
  }
  if (command === "init") {
    const [w, h] = (v.size ?? "1200x860").split("x").map(Number);
    if (w === undefined || h === undefined || !(w > 0) || !(h > 0)) throw new UsageError(`--size takes WxH, got "${v.size}"`);
    const root = initWork(args[0] ?? ".", { kind: v.kind ?? "map", width: w, height: h, notes: v.notes ?? "" });
    console.log(`work made: ${root}`);
    return;
  }
  const dir = findWork(process.cwd());
  const head = (): string | null => headCommit(dir);
  const place = placeOf(v);
  const on = v.on;
  if (on !== undefined) find(dir, on);
  switch (command) {
    case "wait":
      return wait(dir, v.timeout === undefined ? undefined : Number(v.timeout));
    case "read":
      return read(dir);
    case "log":
      for (const a of annotations(readJournal(dir)).values()) printAnnotation(a);
      return;
    case "claim":
      return act(dir, need(args, 1, "an id")[0]!, "claim", "agent", undefined);
    case "ask":
    case "decline": {
      const [id, ...rest] = need(args, 2, "an id and text");
      return act(dir, id!, command, "agent", rest.join(" "));
    }
    case "done": {
      const [id, ...rest] = need(args, 2, "an id and text");
      const a = find(dir, id!);
      transition(a, "done", "agent");
      const text = rest.join(" ");
      const commit = commitAll(dir, `done ${id}: ${text}\n\nFor: ${a.text}`);
      return act(dir, id!, "done", "agent", text, commit);
    }
    case "answer":
    case "reopen": {
      const [id, ...rest] = need(args, command === "answer" ? 2 : 1, command === "answer" ? "an id and text" : "an id");
      return act(dir, id!, command, "person", rest.join(" "));
    }
    case "accept":
      return act(dir, need(args, 1, "an id")[0]!, "accept", "person", undefined);
    case "annotate": {
      const id = newId();
      appendEntry(dir, { type: "annotate", by: "person", id, place: place ?? { kind: "work" }, text: need(args, 1, "text").join(" ") }, head());
      console.log(id);
      return;
    }
    case "reply": {
      const [id, ...rest] = need(args, 2, "an id and text");
      find(dir, id!);
      appendEntry(dir, { type: "reply", by: "person", id: id!, text: rest.join(" ") }, head());
      return;
    }
    case "say":
      appendEntry(dir, { type: "say", by: "agent", text: need(args, 1, "text").join(" "), ...(on ? { id: on } : {}), ...(place ? { place } : {}) }, head());
      return;
    case "show": {
      const [src] = need(args, 1, "a png");
      if (!existsSync(src!)) throw new UsageError(`no file ${src}`);
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${basename(src!)}`;
      copyFileSync(src!, join(dir, "assets", name));
      const asset = relative(dir, join(dir, "assets", name));
      appendEntry(dir, { type: "show", by: "agent", asset, ...(v.text ? { text: v.text } : {}), ...(on ? { id: on } : {}), ...(place ? { place } : {}) }, head());
      console.log(asset);
      return;
    }
    case "progress":
      appendEntry(dir, { type: "progress", by: "agent", text: need(args, 1, "text").join(" ") }, head());
      return;
    default:
      throw new UsageError(`unknown command "${command}"\n\n${USAGE}`);
  }
}

try {
  await main(process.argv.slice(2));
} catch (e) {
  if (e instanceof UsageError || e instanceof JournalError || e instanceof WorkError) {
    console.error(`codapple: ${e.message}`);
    process.exitCode = 1;
  } else {
    throw e;
  }
}
