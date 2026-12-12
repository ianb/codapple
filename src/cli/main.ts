// codapple <command> …: both sides' commands on a work. The agent's commands
// are how an agent acts (claim, ask, done, say, show, progress, render); the
// person's (tell, reply, accept) are what the page does, here so a work can be
// driven from a script or a test. `serve` runs the page; `dev …` are the
// development tools (dev.ts).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { runStudio, STUDIO_USAGE } from "../node/studio.js";
import { overlaySketch, shownMarks } from "../node/overlay.js";
import { renderSvg, resizeSvg } from "../node/svg.js";
import { drawingFile, mediumOf, MEDIUMS } from "../shared/work.js";
import type { Medium } from "../shared/work.js";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import type { Action, MessageEntry, SeenView, Thread, Who } from "../shared/journal.js";
import { author, authorLine, CHAT_THREAD, describeView, JournalError, markNumbers, openThreads, replyAction, transition, viewFlags } from "../shared/journal.js";
import { MarkupError, formatMessage, parseMarkup } from "../shared/markup.js";
import { KINDS, kindOf } from "../shared/kinds.js";
import {
  JOURNAL_FILE,
  LOCAL_DIR,
  SKETCH_FILE,
  WorkError,
  appendEntry,
  AGENT_PATHS,
  commitPaths,
  findWork,
  headCommit,
  history,
  initWork,
  localDir,
  newId,
  readInfo,
  readJournal,
  readThreads,
  studioOf,
} from "../node/work.js";

export const USAGE = `usage: codapple <command> [args] [options]

Messages are text with marks inline: "a castle {point 300,200} with a road {path 300,200 420,260}".
Marks: {point x,y} {path x,y x,y …} {area x,y x,y x,y …} {arrow x,y x,y}; a picture: {image assets/x.png}.
The person's paint is in their messages too: {paint <layer> <size>px x,y …} (or {erase …}) strokes and
{label x,y Name} names; [n]{…} … {/n} is a span (words said while that stroke was drawn).
The general chat is the thread "chat": answer it like any other (say --thread chat, then done chat).

the agent's:
  wait [--timeout s]            block until a thread is open; print each open one as a JSON line, then exit
  read [--json]                 the work: intention, guidance, threads not resolved, recent history
  thread <id> [--full]          one thread in full
  strokes <thread>              the thread's strokes and labels in full, as JSON to copy into the sketch
  claim <thread>                open -> working
  say <text> [--thread t]       a message (in a thread, or a new one of the agent's own)
  show <png> [--thread t] [--caption c]   a picture in a thread (copied into assets/)
  ask <thread> <text>           -> question: ask the person something
  done <thread> <text>          commit the work, say what you did (marks welcome), then -> done
  release <thread>              working -> open: you are stopping without finishing it
  decline <thread> <text>       say why, then -> declined
  progress <text> [--thread t]  what you are doing now (shown live)
  resize <W>x<H>                 change the drawing's size: work.json and the sketch's WORK line, checked and
                                committed together
  render [--thread t] [--view "x y scale" [--size WxH]] [--out dir]
                                render the sketch with dapple; prints the frame's path. --thread draws that
                                thread's marks (strokes too) over it, numbered as the person sees them.
                                --view renders a drawing that draws views (a text param "view") as seen
                                from work point x,y at the top left, scale screen px per work unit, in a
                                WxH window (default 1200x800); a message's "seen at" line gives the flags

the person's (the page does these):
  init <dir> --medium dapple|svg [--kind map|picture] [--title t] [--intention text] [--size WxH]
                                --medium: a dapple sketch (it can move, take input, draw closer views) or one
                                static SVG; chosen once, for good
  tell <text> [--thread chat]   a new thread (or into the general chat)
  reply <thread> <text>         answers a question, or reopens a done one
  accept <thread>               done -> resolved
  close <thread>                resolve it from any state (sent by mistake, no longer wanted)

  log                           every thread, in short
  serve [work] [--port n] [--agent external|mock|claude|codex]   run the page (src/server)
  serve <studio> [--studio]     a studio (a folder with studio.json): one repository, a drawing per
                                folder; the front page lists them and starts new ones. --studio makes one
  dev <tool> …                  development tools: codapple dev help`;

export class UsageError extends Error {
  override name = "UsageError";
}

function need(args: string[], n: number, what: string): string[] {
  if (args.length < n) throw new UsageError(`expected ${what}`);
  return args;
}

function findThread(dir: string, id: string): Thread {
  const t = readThreads(dir).get(id);
  if (t === undefined) throw new UsageError(`no thread ${id}`);
  return t;
}

function message(dir: string, by: Who, thread: string, text: string): MessageEntry {
  const { parts, marks } = parseMarkup(text, () => newId("k"));
  return appendEntry(dir, { type: "message", id: newId("m"), thread, by, parts, marks }) as MessageEntry;
}

function act(dir: string, thread: string, action: Action, by: Who, note: string, commit?: string | null): void {
  const to = transition(findThread(dir, thread), action, by);
  appendEntry(dir, { type: "state", thread, by, action, to, ...(note === "" ? {} : { note }) }, commit === undefined ? {} : { commit });
  console.log(`${thread}: ${to}`);
}

/** A commit subject from an agent's message: its first sentence, marks removed, at most 72 characters. */
export function commitSubject(text: string): string {
  const plain = text.replace(/\{[^{}]*\}/g, "").replace(/\s+/g, " ").trim();
  const first = plain.split(/(?<=[.!?])\s/)[0] ?? plain;
  return first.length <= 72 ? first : `${first.slice(0, 71).trimEnd()}…`;
}

function threadLine(t: Thread): string {
  const last = t.messages.at(-1);
  return JSON.stringify({ thread: t.id, state: t.state, title: t.title, ...(last ? { last: { by: authorLine(last), text: formatMessage(last), ...(last.speech !== undefined && last.speech.stt !== "live" ? { heardLive: last.speech.live } : {}), ...(last.by === "person" && last.view !== undefined ? { seenAt: describeView(last.view), renderSeen: `codapple render ${viewFlags(last.view)}` } : {}) } } : {}) });
}

/** For a spoken message: the browser's live transcript, a second hearing of the same words (where it differs, one of them misheard). */
function heardLive(m: MessageEntry): string {
  if (m.speech === undefined || m.speech.stt === "live" || m.speech.live.trim() === "") return "";
  return `\n      (the browser's live transcript heard: "${m.speech.live.trim()}")`;
}

/** Where the person was looking: the part of the work on their screen, and the render that shows it. */
function seenAt(m: MessageEntry): string {
  if (m.by !== "person" || m.view === undefined) return "";
  return `\n      (seen at ${describeView(m.view)}; to see it: codapple render ${viewFlags(m.view)})`;
}

function printThread(t: Thread, full: boolean): void {
  console.log(`\n${t.id} [${t.state}] ${t.title}`);
  const numbers = markNumbers(t.messages);
  const events = [
    ...t.messages.map((m) => ({ at: m.at, line: `  ${authorLine(m)}: ${formatMessage(m, { full, numbers })}${heardLive(m)}${seenAt(m)}` })),
    ...t.states.map((s) => ({ at: s.at, line: `  - ${s.by} ${s.action} -> ${s.to}${s.note ? `: ${s.note}` : ""}${s.commit ? ` @${s.commit.slice(0, 7)}` : ""}` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  for (const e of events) console.log(e.line);
}

async function wait(dir: string, timeoutS: number | undefined): Promise<void> {
  const ready = (): boolean => {
    const open = openThreads(readJournal(dir));
    for (const t of open) console.log(threadLine(t));
    return open.length > 0;
  };
  if (ready()) return;
  await new Promise<void>((done) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      watcher.close();
      clearInterval(poll);
      if (timer !== undefined) clearTimeout(timer);
      done();
    };
    const check = (): void => {
      if (ready()) finish();
    };
    // fs.watch can miss events; the slow poll is the backstop.
    const watcher = watch(join(dir, JOURNAL_FILE), check);
    const poll = setInterval(check, 2000);
    if (timeoutS !== undefined) {
      timer = setTimeout(() => {
        console.log("timeout: nothing open");
        finish();
      }, timeoutS * 1000);
    }
  });
}

/**
 * A thread's strokes and labels in full, numbered as the person sees them:
 * what the agent copies into its sketch's data. Erasing strokes say "none of
 * this layer here".
 */
export function strokesOf(t: Thread): unknown[] {
  const numbers = markNumbers(t.messages);
  return t.messages.flatMap((m) =>
    m.marks.flatMap((k): unknown[] => {
      const n = numbers.get(k.id);
      if (k.shape.kind === "paint") return [{ n, message: m.id, layer: k.shape.layer, size: k.shape.size, ...(k.shape.erase === true ? { erase: true } : {}), points: k.shape.points }];
      if (k.shape.kind === "label") return [{ n, message: m.id, label: k.shape.text, at: k.shape.at }];
      return [];
    }),
  );
}

function read(dir: string, json: boolean): void {
  const info = readInfo(dir);
  const all = [...readThreads(dir).values()];
  if (json) {
    console.log(JSON.stringify({ dir, info, threads: all.filter((t) => t.state !== "resolved"), history: history(dir, 20) }, null, 2));
    return;
  }
  const kind = kindOf(info.kind);
  console.log(`work: ${dir}`);
  console.log(`"${info.title}", a ${kind.title.toLowerCase()}, ${info.width}x${info.height} (work units; x right, y down)`);
  console.log(`intention: ${info.intention || "(none given)"}`);
  console.log(`\nguidance: ${kind.guidance}`);
  console.log(`\npaint layers (${kind.base.label} under everything): ${kind.layers.map((l) => l.id).join(", ")}. Strokes come in messages; codapple strokes <thread> prints them in full.`);
  if (mediumOf(readInfo(dir)) === "svg") console.log(`\nfiles: ${drawingFile("svg")} is yours to write (one static SVG, shown as an image): draw the strokes and labels you keep into it.`);
  else console.log(`\nfiles: ${SKETCH_FILE} is yours to write (a dapple TEA sketch): copy the strokes and labels you keep into its data.`);
  console.log(`dapple's docs (how to draw): ${dappleDocs()} (read start.md whole first; its index names the topic files)`);
  console.log(`render it: codapple render, then look at the PNG it prints; codapple render --thread <t> shows a thread's marks and strokes over it.`);
  const live = all.filter((t) => t.state !== "resolved");
  console.log(`\nthreads not resolved: ${live.length}`);
  for (const t of live) printThread(t, false);
  console.log("\nrecent history:");
  for (const c of history(dir, 8)) console.log(`  ${c.sha.slice(0, 7)} ${c.subject}`);
}

const require = createRequire(import.meta.url);

/** Folders inside a work that hold a work.json of their own (not under .codapple), relative to it. */
export function nestedWorks(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === LOCAL_DIR || e.name === ".git" || e.name === "node_modules") continue;
      const sub = at === "" ? e.name : `${at}/${e.name}`;
      if (existsSync(join(dir, sub, "work.json"))) found.push(sub);
      else walk(sub);
    }
  };
  walk("");
  return found;
}

/** The medium a new drawing is made as: it must be named, since it cannot change later. */
export function needMedium(medium: string | undefined): Medium {
  if (medium === undefined) throw new UsageError(`a new drawing needs --medium: ${MEDIUMS.join(" or ")} (a dapple sketch can move, take input and draw closer views; an SVG is one static picture); it cannot change later`);
  if (!(MEDIUMS as readonly string[]).includes(medium)) throw new UsageError(`--medium is ${MEDIUMS.join(" or ")}, not "${medium}"`);
  return medium as Medium;
}

/** This CLI's launcher, for child processes (SVG renders run headless Chrome in one). */
const CODAPPLE_BIN = fileURLToPath(new URL("../../bin/codapple.js", import.meta.url));

/** dapple's docs folder. */
export function dappleDocs(): string {
  return join(dirname(require.resolve("@ianb/dapple")), "..", "..", "docs");
}

/** The dapple launcher codapple depends on. */
export function dappleBin(): string {
  // The package's root export is src/exports/core.ts; the launcher is bin/dapple.js beside src/.
  return join(dirname(require.resolve("@ianb/dapple")), "..", "..", "bin", "dapple.js");
}

/**
 * Render the work's sketch with dapple; returns the last frame's path. With a
 * thread, its marks (strokes and labels too) are drawn over the render,
 * numbered as the page shows them.
 */
/** The window `render --view` draws at when no --size is given. */
const VIEW_SIZE = { width: 1200, height: 800 };

/** `--view "x y scale"` and `--size WxH` as a view; a usage error names what is wrong. */
export function parseView(text: string, size: string | undefined): SeenView {
  const nums = text.trim().split(/[\s,]+/).map(Number);
  const [x, y, scale] = nums;
  if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n)) || scale! <= 0) throw new UsageError(`--view takes "x y scale": the work point at the top left and screen pixels per work unit, as in --view "400 700 3"; not ${JSON.stringify(text)}`);
  let width = VIEW_SIZE.width;
  let height = VIEW_SIZE.height;
  if (size !== undefined) {
    const m = /^(\d+)x(\d+)$/.exec(size);
    if (m === null || Number(m[1]) < 50 || Number(m[2]) < 50 || Number(m[1]) > 4000 || Number(m[2]) > 4000) throw new UsageError(`--size takes WxH, each 50 to 4000, as in --size 1200x800; not ${size}`);
    width = Number(m[1]);
    height = Number(m[2]);
  }
  return { x: x!, y: y!, scale: scale!, width, height };
}

export function render(dir: string, opts: { out?: string; thread?: Thread; view?: SeenView } = {}): { frame: string; transcript: string; ok: boolean; output: string } {
  const info = readInfo(dir);
  if (mediumOf(info) === "svg") {
    // A static SVG: rasterized in Chrome, the view and marks placed by codapple itself.
    const outDir = resolve(opts.out ?? join(localDir(dir, "render"), opts.view !== undefined ? "view" : opts.thread !== undefined ? "marked" : "latest"));
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    // Named as dapple names its frame, so the studio finds it for a thumbnail.
    const frame = join(outDir, "frame-0000.png");
    const r = renderSvg({ file: join(dir, drawingFile("svg")), out: frame, work: { width: info.width, height: info.height }, kind: kindOf(info.kind), bin: CODAPPLE_BIN, ...(opts.view === undefined ? {} : { view: opts.view }), ...(opts.thread === undefined ? {} : { marks: shownMarks(opts.thread) }) });
    return { frame: r.ok ? frame : "", transcript: "", ok: r.ok, output: r.output };
  }
  const overlay = opts.thread !== undefined || opts.view !== undefined;
  const dapple = (entry: string, outDir: string, typecheck: boolean): { frame: string; transcript: string; ok: boolean; output: string } => {
    const run = spawnSync(process.execPath, [dappleBin(), "run", entry, "--out", outDir, "--frames", "1", ...(typecheck ? [] : ["--no-typecheck"])], { encoding: "utf8" });
    const frames = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith(".png")).sort() : [];
    return { frame: frames.length > 0 ? join(outDir, frames.at(-1)!) : "", transcript: join(outDir, "transcript.md"), ok: run.status === 0, output: `${run.stdout}${run.stderr}`.trim() };
  };
  // The sketch itself first, type-checked: a broken sketch fails here, marks or not.
  const plain = dapple(join(dir, SKETCH_FILE), resolve(overlay ? join(localDir(dir, "render"), "latest") : (opts.out ?? join(localDir(dir, "render"), "latest"))), true);
  if (!overlay || !plain.ok) return plain;
  // The overlay: a temporary wrapper sketch, private to this render, importing the work's sketch.
  const tmp = localDir(dir, "overlay", newId("o"));
  const entry = join(tmp, "overlay-tea.ts");
  writeFileSync(entry, overlaySketch({ marks: opts.thread === undefined ? [] : shownMarks(opts.thread), kind: kindOf(readInfo(dir).kind), ...(opts.view === undefined ? {} : { view: opts.view }) }));
  try {
    return dapple(entry, resolve(opts.out ?? join(localDir(dir, "render"), opts.view !== undefined ? "view" : "marked")), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The URL of the server serving a studio, from the note it leaves in the studio's .codapple folder, or null. */
function studioServer(studio: string): string | null {
  try {
    const info = JSON.parse(readFileSync(join(studio, ".codapple", "server.json"), "utf8")) as { url?: string; pid?: number };
    if (info.url === undefined || info.pid === undefined) return null;
    process.kill(info.pid, 0); // still running?
    return info.url;
  } catch {
    return null;
  }
}

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === "dev") {
    const { dev } = await import("./dev.js");
    return dev(rest);
  }
  if (command === "raster") {
    // renderSvg's child process: headless Chrome, out of the synchronous CLI.
    const { raster } = await import("../node/svg.js");
    return raster(rest[0] ?? "");
  }
  if (command === "serve") {
    const { serveCommand } = await import("../server/main.js");
    return serveCommand(rest);
  }
  if (command === "studio") {
    // The studio agent's commands. While the studio is served they run in the server, which closes a
    // drawing before moving or removing it and shows every change on the page; otherwise here.
    const studio = studioOf(process.cwd());
    if (studio === null) throw new UsageError(`not in a studio: no studio.json in ${process.cwd()} or above`);
    if (rest.length === 0 || rest[0] === "help" || rest.includes("--help")) return console.log(STUDIO_USAGE);
    const served = studioServer(studio);
    if (served !== null) {
      const res = await fetch(`${served}api/studio/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ args: rest }) }).catch(() => null);
      if (res !== null) {
        const r = (await res.json()) as { out?: string; error?: string };
        if (r.error !== undefined) throw new UsageError(r.error);
        return console.log(r.out ?? "");
      }
    }
    return console.log(runStudio(studio, rest));
  }
  // In a sandbox that hides the GPU and keeps .git read-only (Codex's), the commands that
  // render or commit are run by the codapple server, outside it, with the same arguments.
  const server = process.env["CODAPPLE_SERVER"];
  if (server !== undefined && server !== "" && (command === "render" || command === "done" || command === "resize")) {
    const res = await fetch(`${server}/api/cli`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ args: argv, cwd: process.cwd() }) });
    const r = (await res.json()) as { code?: number; out?: string; error?: string };
    if (r.out !== undefined && r.out !== "") (r.code === 0 ? console.log : console.error)(r.out);
    if (r.error !== undefined) console.error(r.error);
    process.exitCode = r.code ?? 1;
    return;
  }
  const { values: v, positionals: args } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      thread: { type: "string" },
      caption: { type: "string" },
      timeout: { type: "string" },
      kind: { type: "string" },
      title: { type: "string" },
      intention: { type: "string" },
      size: { type: "string" },
      out: { type: "string" },
      view: { type: "string" },
      medium: { type: "string" },
      json: { type: "boolean" },
      full: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (command === undefined || command === "help" || v.help === true) {
    console.log(USAGE);
    return;
  }
  if (command === "init") {
    const [target] = need(args, 1, "a folder for the work");
    // In a studio, drawings are made by the studio's own command, which places, names and lists them.
    if (studioOf(resolve(target!)) !== null) throw new UsageError(`${resolve(target!)} is in a studio: make the drawing with codapple studio new "Title" --medium dapple|svg [--path p] [--intention text], run from the studio`);
    const kind = kindOf(v.kind ?? "map");
    const [w, h] = v.size === undefined ? kind.size : v.size.split("x").map(Number);
    if (w === undefined || h === undefined || !(w > 0) || !(h > 0)) throw new UsageError(`--size takes WxH, got "${v.size}"`);
    const root = initWork(target!, { kind: kind.id, medium: needMedium(v.medium), title: v.title ?? basename(resolve(target!)), intention: v.intention ?? "", width: w, height: h });
    console.log(`work made: ${root}`);
    return;
  }
  const dir = findWork(process.cwd());
  if (v.thread !== undefined && v.thread !== CHAT_THREAD) findThread(dir, v.thread);
  switch (command) {
    case "wait":
      return wait(dir, v.timeout === undefined ? undefined : Number(v.timeout));
    case "read":
      return read(dir, v.json === true);
    case "log":
      for (const t of readThreads(dir).values()) printThread(t, false);
      return;
    case "thread":
      return printThread(findThread(dir, need(args, 1, "a thread id")[0]!), v.full === true);
    case "strokes":
      // One stroke per line, so a part of it is easy to take.
      return console.log(`[\n${strokesOf(findThread(dir, need(args, 1, "a thread id")[0]!)).map((x) => `  ${JSON.stringify(x)}`).join(",\n")}\n]`);
    case "claim":
      return act(dir, need(args, 1, "a thread id")[0]!, "claim", "agent", "");
    case "ask": {
      const [thread, ...text] = need(args, 2, "a thread id and a question");
      transition(findThread(dir, thread!), "ask", "agent");
      message(dir, "agent", thread!, text.join(" "));
      return act(dir, thread!, "ask", "agent", "");
    }
    case "decline": {
      // The reason is a message (marks and all); the state change carries no note.
      const [thread, ...text] = need(args, 2, "a thread id and a reason");
      transition(findThread(dir, thread!), "decline", "agent");
      message(dir, "agent", thread!, text.join(" "));
      return act(dir, thread!, "decline", "agent", "");
    }
    case "done": {
      // What was done is a message (its marks show on the canvas); the commit's subject is its first sentence.
      const [thread, ...text] = need(args, 2, "a thread id and what you did");
      const t = findThread(dir, thread!);
      transition(t, "done", "agent");
      const said = text.join(" ");
      parseMarkup(said, () => "check"); // a bad mark fails before anything is written
      const subject = commitSubject(said);
      // A drawing inside this one would never be listed or served: refuse, and say how to make one.
      const nested = nestedWorks(dir);
      if (nested.length > 0) throw new UsageError(`${nested.join(", ")} ${nested.length === 1 ? "is a drawing" : "are drawings"} inside this one (a work.json), so ${t.id} is not done yet: drawings do not go inside drawings, and the studio never shows one there. Remove it, and make a new drawing with codapple studio new "Title" --medium dapple|svg --path <folder>/<name>, beside this one.`);
      // A drawing that does not build is not done.
      const check = render(dir);
      if (!check.ok) throw new UsageError(`the drawing does not render, so ${t.id} is not done yet:\n${check.output.split("\n").slice(-15).join("\n")}`);
      const commit = commitPaths(dir, `${subject}\n\n${subject === said.trim() ? "" : `${said}\n\n`}Thread ${t.id}: ${t.title}`, AGENT_PATHS);
      appendEntry(dir, { type: "message", id: newId("m"), thread: t.id, by: "agent", ...parseMarkup(said, () => newId("k")) }, { commit });
      return act(dir, thread!, "done", "agent", "", commit);
    }
    case "resize": {
      // The drawing's size is the person's file (work.json) and the sketch's WORK line: both change together, in one commit.
      const [size] = need(args, 1, "a size, WxH");
      const m = /^(\d+)x(\d+)$/.exec(size!);
      const w = Number(m?.[1]);
      const h = Number(m?.[2]);
      if (m === null || w < 100 || h < 100 || w > 8000 || h > 8000) throw new UsageError(`resize takes WxH, each 100 to 8000, got "${size}"`);
      const info = readInfo(dir);
      const svg = mediumOf(info) === "svg";
      const sketchFile = join(dir, drawingFile(mediumOf(info)));
      const sketchBefore = readFileSync(sketchFile, "utf8");
      const workRe = /^const WORK = \{[^}\n]*\};$/m;
      const infoBefore = readFileSync(join(dir, "work.json"), "utf8");
      writeFileSync(join(dir, "work.json"), `${JSON.stringify({ ...info, width: w, height: h }, null, 2)}\n`);
      // An SVG's root carries its size (width, height, viewBox); a sketch's, its WORK line.
      if (svg) writeFileSync(sketchFile, resizeSvg(sketchBefore, w, h));
      else if (workRe.test(sketchBefore)) writeFileSync(sketchFile, sketchBefore.replace(workRe, `const WORK = { width: ${w}, height: ${h} };`));
      const check = render(dir);
      if (!check.ok) {
        writeFileSync(join(dir, "work.json"), infoBefore);
        writeFileSync(sketchFile, sketchBefore);
        throw new UsageError(`the drawing does not render at ${w}x${h}, so nothing changed:\n${check.output.split("\n").slice(-15).join("\n")}`);
      }
      const commit = commitPaths(dir, `resize to ${w}×${h} (was ${info.width}×${info.height})`, [".", "work.json"]);
      console.log(`${w}x${h}${svg || workRe.test(sketchBefore) ? "" : " (the sketch has no `const WORK = {…};` line: make it draw at the new size)"}; commit ${commit?.slice(0, 7)}`);
      return;
    }
    case "say": {
      const text = need(args, 1, "text").join(" ");
      const m = message(dir, "agent", v.thread ?? newId("t"), text);
      console.log(m.thread);
      return;
    }
    case "show": {
      const [src] = need(args, 1, "a png");
      if (!existsSync(src!)) throw new UsageError(`no file ${src}`);
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${basename(src!)}`;
      copyFileSync(src!, join(dir, "assets", name));
      const image = relative(dir, join(dir, "assets", name));
      appendEntry(dir, {
        type: "message",
        id: newId("m"),
        thread: v.thread ?? newId("t"),
        by: "agent",
        parts: [{ image, ...(v.caption === undefined ? {} : { caption: v.caption }) }],
        marks: [],
      });
      console.log(image);
      return;
    }
    case "progress":
      appendEntry(dir, { type: "progress", by: "agent", text: need(args, 1, "text").join(" "), ...(v.thread === undefined ? {} : { thread: v.thread }) });
      return;
    case "render": {
      const view = v.view === undefined ? undefined : parseView(v.view, v.size);
      const r = render(dir, { ...(v.out === undefined ? {} : { out: v.out }), ...(v.thread === undefined ? {} : { thread: findThread(dir, v.thread) }), ...(view === undefined ? {} : { view }) });
      if (!r.ok) {
        console.error(r.output);
        process.exitCode = 1;
      }
      console.log(r.frame === "" ? "no frame rendered" : r.frame);
      if (r.transcript !== "") console.log(`transcript: ${r.transcript}`);
      return;
    }
    case "tell": {
      const m = message(dir, "person", v.thread ?? newId("t"), need(args, 1, "text").join(" "));
      console.log(m.thread);
      return;
    }
    case "reply": {
      const [thread, ...text] = need(args, 2, "a thread id and text");
      const t = findThread(dir, thread!);
      message(dir, "person", thread!, text.join(" "));
      const action = replyAction(t.state);
      if (action !== null) act(dir, thread!, action, "person", "");
      return;
    }
    case "accept":
      return act(dir, need(args, 1, "a thread id")[0]!, "accept", "person", "");
    case "close":
      return act(dir, need(args, 1, "a thread id")[0]!, "close", "person", "");
    case "release":
      return act(dir, need(args, 1, "a thread id")[0]!, "release", "agent", "");
    case "kinds":
      for (const k of Object.values(KINDS)) console.log(`${k.id}: ${k.title} (${k.layers.map((l) => l.id).join(", ")})`);
      return;
    case "head":
      console.log(headCommit(dir) ?? "(no commits)");
      return;
    default:
      throw new UsageError(`unknown command "${command}"\n\n${USAGE}`);
  }
}

export function reportError(e: unknown): void {
  if (e instanceof UsageError || e instanceof JournalError || e instanceof WorkError || e instanceof MarkupError) {
    console.error(`codapple: ${e.message}`);
    process.exitCode = 1;
  } else {
    throw e;
  }
}
