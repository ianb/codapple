// codapple <command> …: both sides' commands on a work. The agent's commands
// are how an agent acts (claim, ask, done, say, show, progress, render); the
// person's (tell, reply, accept) are what the page does, here so a work can be
// driven from a script or a test. `serve` runs the page; `dev …` are the
// development tools (dev.ts).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { runStudio, STUDIO_USAGE } from "../node/studio.js";
import { overlayFigure, shownMarks } from "../node/overlay.js";
import { renderSvg, resizeSvg } from "../node/svg.js";
import { drawingFile, mediumOf, MEDIUMS } from "../shared/work.js";
import type { Medium } from "../shared/work.js";
import { MANIFEST, agentGuide, dappleBin, lastSnapshot, manifestAt, refreshManifest } from "../node/figure.js";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import type { Action, FigureAt, InputLine, MessageEntry, ParamValues, SeenView, Thread, Who } from "../shared/journal.js";
import { author, authorLine, CHAT_THREAD, describeFigure, describeView, JournalError, markNumbers, oneLine, openThreads, replayRecipe, replyAction, stateFlags, transition, viewFlags } from "../shared/journal.js";
import { MarkupError, formatMessage, parseMarkup } from "../shared/markup.js";
import { resolveState, stateLinkProblems, stateLinks, stateRecipe } from "../shared/state-link.js";
import type { Clock, ResolvedState, StateContext } from "../shared/state-link.js";
import { KINDS, kindOf } from "../shared/kinds.js";
import {
  JOURNAL_FILE,
  LOCAL_DIR,
  FIGURE_FILE, SVG_INFO, isWork, writeInfo,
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
An agent's reply can offer a state of the figure to click: [words](state:key=value&key=value), with
preset=<name>, message=<id> or inputs=<file beside figure.ts> (replayed), the figure's params by name
(starting values), tick=<n> (or at=<n> inputs, without time), play=true, seed=<n>, clock=<date|instant>,
zone=<zone>, motion=reduced|full and view=x,y,scale (param.<name>= for a param called like one of those). say, ask, done and decline refuse a link the
figure cannot take; render --state "key=value&key=value" renders the state a link names.
The general chat is the thread "chat": answer it like any other (say --thread chat, then done chat).

the agent's:
  wait [--timeout s]            block until a thread is open; print each open one as a JSON line, then exit
  read [--json]                 the work, accepts, parameters, presets, guidance, open threads and history
  thread <id> [--full]          one thread in full
  strokes <thread>              the thread's strokes and labels in full, as JSON to copy into the figure
  claim <thread>                open -> working
  say <text> [--thread t]       a message (in a thread, or a new one of the agent's own)
  show <png> [--thread t] [--caption c]   a picture in a thread (copied into assets/)
  ask <thread> <text>           -> question: ask the person something
  done <thread> <text>          commit the work, say what you did (marks welcome), then -> done
  release <thread>              working -> open: you are stopping without finishing it
  decline <thread> <text>       say why, then -> declined
  progress <text> [--thread t]  what you are doing now (shown live)
  resize <W>x<H>                 change the logical size and source, checked and
                                committed together
  render [--moment name | --message id [--mark n] | --state "key=value&…" | [--inputs file.json] [--ticks N] [--seed n]]
         [--param name=value]...
         [--thread t] [--view "x y scale" [--size WxH]] [--out dir]
                                render the preview and print the final snapshot path. --moment renders a
                                preset (a moment in dapple.json). --message renders the figure as the person
                                had it when they sent that message (its tick, seed, parameters and recorded
                                inputs, and its view for a drawing that draws views); with --mark n, as it was
                                at the tick mark n was made. --state renders the state a state link names
                                (preset=, message=, inputs=, tick=, seed=, clock=, motion= and params, as after
                                "state:" in the link).
                                --param sets a starting parameter. --thread draws that
                                thread's marks (strokes too) over it, numbered as the person sees them.
                                --view renders a drawing that draws views (a text param "view") as seen
                                from work point x,y at the top left, scale screen px per work unit, in a
                                WxH window (default 1200x800); a message's "seen at" line gives the flags

the person's (the page does these):
  init <dir> --medium dapple|svg [--kind map|picture] [--title t] [--intention text] [--size WxH]
                                --medium: dapple for a still or interactive figure, svg for a standalone SVG file
  tell <text> [--thread chat]   a new thread (or into the general chat)
  reply <thread> <text>         answers a question, or reopens a done one
  accept <thread>               done -> resolved
  close <thread>                resolve it from any state (sent by mistake, no longer wanted)

  migrate <work> [--write]      check a conversion on a copy. Only --write changes the work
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

/** What a state link is checked against: the figure as it is, and the states the person's messages recorded; null for an SVG. */
function stateContext(dir: string): StateContext | null {
  if (mediumOf(readInfo(dir)) === "svg") return null;
  const manifest = manifestAt(dir);
  const entries = readJournal(dir);
  return { accepts: manifest.accepts, moments: manifest.moments, message: (id) => entries.find((e): e is MessageEntry => e.type === "message" && e.id === id)?.figure };
}

/**
 * What dapple says of a link's state as a run: its inputs file is beside the figure, parses, and every line is one
 * the figure accepts, with its clock and params (the check a preset's recipe gets). Null when it would run.
 */
async function runProblem(dir: string, state: ResolvedState): Promise<string | null> {
  const { momentPlan, momentRun, toTeaModule } = await import("@ianb/dapple/headless");
  const manifest = manifestAt(dir);
  const accepts = manifest.accepts ?? {};
  // The figure's declaration, as dapple reads a module's: the checks need nothing of its code.
  const module = toTeaModule({ accepts, draw: () => null, init: () => null, update: (m: unknown) => m, ...(accepts.time === "request" ? { wake: () => "never" } : {}) });
  const inputs = state.inputs;
  const file = inputs === undefined ? undefined : "file" in inputs ? inputs.file : "preset" in inputs ? manifest.moments?.[inputs.preset]?.inputs : undefined;
  try {
    if (inputs !== undefined && "file" in inputs && !existsSync(join(dir, inputs.file))) return `there is no inputs file ${inputs.file} beside figure.ts: write it first (the lines codapple render --inputs takes)`;
    if (inputs !== undefined && "path" in inputs) momentPlan({ module, moment: stateRecipe(state), name: "state", inputs: JSON.parse(readFileSync(join(dir, inputs.path), "utf8")) });
    else momentRun(dir, { module, manifest: { moments: { state: { ...stateRecipe(state), ...(file === undefined ? {} : { inputs: file }) } } }, name: "state" });
    return null;
  } catch (error) {
    return `${file === undefined ? "" : `${file}: `}${(error instanceof Error ? error.message : String(error)).replace(/^dapple\.json: /, "")}`;
  }
}

/** Refuse an agent's text whose state links ([words](state:…)) the figure cannot take, naming each and what would be right. */
async function checkStateLinks(dir: string, text: string): Promise<void> {
  const ctx = stateContext(dir);
  const problems = stateLinkProblems(text, ctx);
  // Those that name a state the figure has are then checked as runs: their inputs, line by line.
  for (const { link, spec } of stateLinks(text)) {
    const state = ctx === null ? null : resolveState(spec, ctx).state;
    const problem = state === null ? null : await runProblem(dir, state);
    if (problem !== null) problems.push(`${link}: ${problem}`);
  }
  if (problems.length > 0) throw new UsageError(`a state link in your message does not fit the figure, so nothing was sent:\n  ${problems.join("\n  ")}\nA state link is [words](state:key=value&key=value) with preset=, message= or inputs=<file beside figure.ts>, tick=, seed=, clock=, zone=, motion=, play=true, view=x,y,scale and the figure's params; codapple render --state "key=value&key=value" renders the state a link names.`);
}

async function message(dir: string, by: Who, thread: string, text: string): Promise<MessageEntry> {
  // What an agent offers the person to click is checked before the person sees it.
  if (by === "agent") await checkStateLinks(dir, text);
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
  return JSON.stringify({ thread: t.id, state: t.state, title: t.title, ...(last ? { last: { by: authorLine(last), text: formatMessage(last), ...(last.figure !== undefined && { figure: describeFigure(last.figure), renderFigure: `codapple render ${stateFlags(last.id)}` }), ...(last.speech !== undefined && last.speech.stt !== "live" ? { heardLive: last.speech.live } : {}), ...(last.by === "person" && last.view !== undefined ? { seenAt: describeView(last.view), renderSeen: `codapple render ${viewFlags(last.view)}` } : {}) } } : {}) });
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

/**
 * The figure's state when the person sent a message, and each mark made at another tick, with the renders that
 * reproduce them. The words are the page's and the recording's, not the person's.
 */
function figureAt(m: MessageEntry, numbers: ReadonlyMap<string, number>): string {
  const f = m.figure;
  if (m.by !== "person" || f === undefined) return "";
  const r = f.replay;
  const notes = [
    ...(r.exact ? [] : ["the render is one tick later than what was on screen"]),
    ...(r.tooLarge === undefined ? [] : [`its recorded inputs were too large to keep (${Math.round(r.tooLarge / 1024)} KB), so the render runs the ticks without them`]),
    ...(r.dropped === undefined ? [] : [`${r.dropped} pointer inputs are left out (they depend on the person's window)`]),
  ];
  // The page's record, set apart from what was said: every value from the figure is on one line.
  const lines = [`\n      (figure state, recorded by the page: ${describeFigure(f) || "as it starts"}, seed ${f.seed}; to see it: codapple render ${stateFlags(m.id)}${notes.length > 0 ? `; ${notes.join("; ")}` : ""})`];
  for (const k of m.marks) {
    if (k.tick === undefined || k.tick === f.tick) continue;
    const n = numbers.get(k.id);
    const params = k.params === undefined ? "" : `, with ${Object.entries(k.params).map(([name, v]) => `${oneLine(name)}=${oneLine(String(v))}`).join(" ")}`;
    // A mark made after the tick the message was sent on (the person went back before sending) is past what was recorded.
    const see = f.tick !== undefined && k.tick > f.tick ? "the message was sent from an earlier tick, so its recording does not reach it" : `to see it then: codapple render ${stateFlags(m.id, n)}`;
    lines.push(`\n      (mark ${n} was made at tick ${k.tick}${params}; ${see})`);
  }
  return lines.join("");
}

/** A figure's declared parameters, one per line, as the person can set them. */
export function paramLines(params: Record<string, { type: string; label?: string; hint?: string; panel?: boolean; min?: number; max?: number; step?: number; default?: unknown; options?: readonly string[] }> | undefined): string[] {
  return Object.entries(params ?? {}).map(([name, p]) => {
    const range = p.type === "number" ? ` ${p.min}..${p.max}${p.step === undefined ? "" : ` step ${p.step}`}` : p.type === "select" ? ` one of ${(p.options ?? []).join(", ")}` : "";
    const shown = p.panel === false ? "not shown to the person" : "the person sets it in the sidebar";
    const host = name === "view" && p.type === "text";
    return `  ${name}: ${p.type}${range}${p.type === "button" ? "" : `, default ${JSON.stringify(p.default)}`}${p.label === undefined ? "" : `, labelled "${oneLine(p.label)}"`}${p.hint === undefined ? "" : ` (${oneLine(p.hint)})`}; ${host ? "set by the editor to the person's view" : shown}`;
  });
}

function printThread(t: Thread, full: boolean): void {
  console.log(`\n${t.id} [${t.state}] ${t.title}`);
  const numbers = markNumbers(t.messages);
  const events = [
    ...t.messages.map((m) => ({ at: m.at, line: `  ${authorLine(m)}: ${formatMessage(m, { full, numbers })}${heardLive(m)}${seenAt(m)}${figureAt(m, numbers)}` })),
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
 * what the agent copies into its figure's data. Erasing strokes say "none of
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
  const manifest = mediumOf(info) === "svg" ? undefined : manifestAt(dir);
  if (json) {
    console.log(JSON.stringify({ dir, info, manifest, threads: all.filter((t) => t.state !== "resolved"), history: history(dir, 20) }, null, 2));
    return;
  }
  const kind = kindOf(info.kind);
  console.log(`work: ${dir}`);
  console.log(`"${info.title}", a ${kind.title.toLowerCase()}, ${info.width}x${info.height} (work units; x right, y down)`);
  console.log(`intention: ${info.intention || "(none given)"}`);
  console.log(`\nguidance: ${kind.guidance}`);
  console.log(`\npaint layers (${kind.base.label} under everything): ${kind.layers.map((l) => l.id).join(", ")}. Strokes come in messages; codapple strokes <thread> prints them in full.`);
  if (!manifest) console.log("\nEdit drawing.svg directly (one static SVG, shown as an image).");
  else {
    console.log("\nEdit figure.ts and the authored fields of dapple.json. Keep hosts.codapple intact.");
    console.log("accepts:", JSON.stringify(manifest.accepts), "summary:", manifest.summary);
    const params = paramLines(manifest.accepts?.params);
    console.log(params.length === 0 ? "parameters: none declared (accepts.params)" : `parameters (accepts.params; codapple render --param name=value starts a render with one set):\n${params.join("\n")}`);
    const presets = Object.entries(manifest.moments ?? {});
    console.log(presets.length === 0 ? "presets: none" : `presets (dapple.json moments; the person saves and chooses them on the page, and each is live there):\n${presets.map(([name, r]) => `  ${JSON.stringify(name)}: ${JSON.stringify(r)}${name === manifest.preview ? " (the preview)" : ""}`).join("\n")}`);
    console.log("renderers:", JSON.stringify(manifest.renderers ?? {}));
    console.log(agentGuide());
    console.log("Use codapple render --moment NAME (a preset), --message ID (the figure as the person had it) or --inputs FILE [--ticks N]. Render refreshes dapple.json.");
  }
  console.log(`render it: codapple render, then look at the PNG it prints; codapple render --thread <t> shows a thread's marks and strokes over it.`);
  const live = all.filter((t) => t.state !== "resolved");
  console.log(`\nthreads not resolved: ${live.length}`);
  for (const t of live) printThread(t, false);
  console.log("\nrecent history:");
  for (const c of history(dir, 8)) console.log(`  ${c.sha.slice(0, 7)} ${c.subject}`);
}



/** Folders inside a work that hold a work of their own (not under .codapple), relative to it. */
export function nestedWorks(dir: string): string[] {
  const found: string[] = [];
  const walk = (at: string): void => {
    for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === LOCAL_DIR || e.name === ".git" || e.name === "node_modules") continue;
      const sub = at === "" ? e.name : `${at}/${e.name}`;
      if (isWork(join(dir, sub))) found.push(sub);
      else walk(sub);
    }
  };
  walk("");
  return found;
}

/** The medium a new drawing is made as: it must be named, since it cannot change later. */
export function needMedium(medium: string | undefined): Medium {
  if (medium === undefined) throw new UsageError(`a new drawing needs --medium: ${MEDIUMS.join(" or ")} (a dapple figure can move, take input and draw closer views; an SVG is one static picture); it cannot change later`);
  if (!(MEDIUMS as readonly string[]).includes(medium)) throw new UsageError(`--medium is ${MEDIUMS.join(" or ")}, not "${medium}"`);
  return medium as Medium;
}

/** This CLI's launcher, for child processes (SVG renders run headless Chrome in one). */
const CODAPPLE_BIN = fileURLToPath(new URL("../../bin/codapple.js", import.meta.url));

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

/** A mark of a message by the number the person sees on it. */
function markNumbered(dir: string, a: { message: MessageEntry; n: number }) {
  const { message, n } = a;
  const thread = readThreads(dir).get(message.thread);
  const numbers = markNumbers(thread?.messages ?? [message]);
  const mark = message.marks.find((k) => numbers.get(k.id) === n);
  if (mark === undefined) throw new UsageError(`message ${message.id} has no mark ${n}`);
  if (mark.tick === undefined) throw new UsageError(`mark ${n} has no tick of its own: it was made at the message's state (codapple render --message ${message.id})`);
  return mark;
}

/**
 * The dapple run that replays a message's figure state (or a mark's tick): its recorded inputs up to the position,
 * written beside the render, with the seed and starting params as flags. A mark's own params, where they differ and
 * there are no recorded inputs to say so, start the run.
 */
export function stateRun(dir: string, a: { message: string; mark?: number }): { flags: string[]; view?: SeenView } {
  const message = readJournal(dir).find((e): e is MessageEntry => e.type === "message" && e.id === a.message);
  if (message === undefined) throw new UsageError(`no message ${a.message}`);
  const f: FigureAt | undefined = message.figure;
  if (f === undefined) throw new UsageError(`message ${a.message} has no figure state (it was sent on a still or an SVG, by an agent, or before states were kept)`);
  const mark = a.mark === undefined ? undefined : markNumbered(dir, { message, n: a.mark });
  if (mark?.tick !== undefined && f.tick !== undefined && mark.tick > f.tick) throw new UsageError(`mark ${a.mark} was made at tick ${mark.tick}, after the tick the message was sent on (${f.tick}): the person went back before sending, and the recording does not reach it. Render the message's own state, or --ticks ${mark.tick} for the ticks alone.`);
  const recipe = replayRecipe(f, mark?.tick);
  const timed = f.tick !== undefined;
  const params: ParamValues = { ...recipe.params, ...(recipe.inputs === undefined ? mark?.params : {}) };
  const flags = recipeFlags(dir, { seed: recipe.seed, at: recipe.at, params, timed, name: `state-${a.message}${a.mark === undefined ? "" : `-mark${a.mark}`}`, ...(recipe.inputs === undefined ? {} : { inputs: recipe.inputs }) });
  return { flags, ...(message.view === undefined ? {} : { view: message.view }) };
}

/**
 * The dapple run flags of a recipe: its seed and starting params, its horizon when it has time, and its recorded
 * inputs (a path in the work) up to the position, written beside the render under `name`.
 */
function recipeFlags(dir: string, r: { seed: number; at?: number; params: ParamValues; inputs?: string; timed: boolean; name: string; clock?: Clock; reducedMotion?: boolean }): string[] {
  const at = r.at;
  const clock = r.clock === undefined ? [] : "date" in r.clock ? [`--date=${r.clock.date}`] : [`--clock=${r.clock.instant}`, ...(r.clock.zone === undefined ? [] : [`--zone=${r.clock.zone}`])];
  // (One word each: a negative seed or a value that starts with a dash is not read as a flag.)
  const flags = [`--seed=${r.seed}`, ...Object.entries(r.params).map(([name, v]) => `--param=${name}=${String(v)}`), ...(r.timed && at !== undefined ? [`--ticks=${at + 1}`] : []), ...clock];
  if (r.inputs === undefined && r.reducedMotion === undefined) return flags;
  const file = r.inputs === undefined ? undefined : join(dir, r.inputs);
  if (file !== undefined && !existsSync(file)) throw new UsageError(`the recorded inputs are missing (${r.inputs})`);
  const read = file === undefined ? [] : (JSON.parse(readFileSync(file, "utf8")) as InputLine[]);
  // The motion setting has no flag: it is a line of the inputs file (one the file has already stands).
  const lines = r.reducedMotion === undefined || read.some((e) => e.type === "motion") ? read : [{ type: "motion", reduced: r.reducedMotion }, ...read];
  // A timed run takes no input at or past its horizon; a run without time takes them in order, the first `at`.
  let taken = 0;
  const isInput = (e: InputLine): boolean => e.type !== "clock-start" && e.type !== "motion";
  const upTo = at === undefined ? lines : lines.filter((e) => (!isInput(e) ? true : r.timed ? (e.tick ?? 0) <= at : ++taken <= at));
  const out = join(localDir(dir, "render"), `${r.name}-inputs.json`);
  writeFileSync(out, JSON.stringify(upTo, null, 1) + "\n");
  return [...flags, `--inputs=${out}`];
}

/** The dapple run of the state a state link names (its query, as in [words](state:…)): what the person gets when they click it. */
export function linkRun(dir: string, spec: string, size: string | undefined): { flags: string[]; view?: SeenView } {
  const ctx = stateContext(dir);
  const { state, problems } = ctx === null ? { state: null, problems: ["this drawing is not a dapple figure"] } : resolveState(spec.replace(/^state:/, ""), ctx);
  if (state === null) throw new UsageError(`--state ${spec}: ${problems.join("; ")}`);
  const manifest = manifestAt(dir);
  const timed = (manifest.accepts?.time ?? "none") !== "none";
  const inputs = state.inputs === undefined ? undefined : "preset" in state.inputs ? manifest.moments?.[state.inputs.preset]?.inputs : "file" in state.inputs ? state.inputs.file : state.inputs.path;
  // A figure with time and no tick asked for starts afresh on the page, playing: the render is of its usual run.
  const flags = recipeFlags(dir, { seed: state.seed, params: state.params, timed, name: "state-link", ...(state.at === undefined ? {} : { at: state.at }), ...(inputs === undefined ? {} : { inputs }), ...(state.clock === undefined ? {} : { clock: state.clock }), ...(state.reducedMotion === undefined ? {} : { reducedMotion: state.reducedMotion }) });
  return { flags, ...(state.view === undefined ? {} : { view: parseView(state.view, size) }) };
}

export function render(dir: string, opts: { out?: string; thread?: Thread; view?: SeenView; moment?: string; ticks?: string; inputs?: string; verify?: boolean; message?: string; mark?: number; params?: string[]; seed?: string; state?: string; size?: string } = {}): { snapshot: string; transcript: string; ok: boolean; output: string } {
  const info = readInfo(dir);
  if (mediumOf(info) === "svg") {
    if (opts.moment || opts.inputs || opts.ticks || opts.message || opts.state !== undefined || opts.mark !== undefined || opts.params?.length || opts.seed) throw new UsageError("a standalone SVG has no presets, states, inputs, ticks or parameters");
    // A static SVG: rasterized in Chrome, the view and marks placed by codapple itself.
    const outDir = resolve(opts.out ?? join(localDir(dir, "render"), opts.view !== undefined ? "view" : opts.thread !== undefined ? "marked" : "latest"));
    mkdirSync(outDir, { recursive: true });
    // Named as dapple names its snapshot, so the studio finds it for a thumbnail.
    const snapshot = join(outDir, "input-0000.png");
    const r = renderSvg({ file: join(dir, drawingFile("svg")), out: snapshot, work: { width: info.width, height: info.height }, kind: kindOf(info.kind), bin: CODAPPLE_BIN, ...(opts.view === undefined ? {} : { view: opts.view }), ...(opts.thread === undefined ? {} : { marks: shownMarks(opts.thread) }) });
    return { snapshot: r.ok ? snapshot : "", transcript: "", ok: r.ok, output: r.output };
  }
  try {
    refreshManifest(dir);
    if (opts.verify) refreshManifest(dir, true);
  } catch (error) {
    throw new UsageError(`cannot refresh or verify the figure manifest: ${String(error)}`);
  }
  const manifest = manifestAt(dir);
  const drawsView = manifest.accepts?.params?.view?.type === "text";
  if (opts.view && !drawsView) throw new UsageError("this figure does not draw views (no text setting accepts.params.view)");
  const scripted = opts.inputs !== undefined || opts.ticks !== undefined || opts.seed !== undefined;
  if (opts.moment !== undefined && scripted) throw new UsageError("--moment replaces --inputs, --ticks and --seed");
  if (opts.message !== undefined && (scripted || opts.moment !== undefined)) throw new UsageError("--message replaces --moment, --inputs, --ticks and --seed");
  if (opts.mark !== undefined && opts.message === undefined) throw new UsageError("--mark goes with --message: the message the mark is in");
  // A message's state: its own run, and for a drawing that draws views, the view it was sent from.
  if (opts.state !== undefined && (scripted || opts.moment !== undefined || opts.message !== undefined || (opts.params?.length ?? 0) > 0)) throw new UsageError("--state names the whole state (a preset, a message, params, a tick, a seed): give it alone, not with --moment, --message, --inputs, --ticks, --seed or --param");
  // A state link's state: what the person gets when they click it.
  const state = opts.state !== undefined ? linkRun(dir, opts.state, opts.size) : opts.message === undefined ? undefined : stateRun(dir, { message: opts.message, ...(opts.mark === undefined ? {} : { mark: opts.mark }) });
  if (state?.view !== undefined && drawsView && opts.view === undefined) opts = { ...opts, view: state.view };
  const moment = opts.moment ?? (scripted || state !== undefined ? undefined : manifest.preview);
  const flags = [
    ...(moment === undefined ? [] : [`--moment=${moment}`]),
    ...(state?.flags ?? []),
    ...(opts.inputs === undefined ? [] : [`--inputs=${resolve(opts.inputs)}`]),
    ...(opts.ticks === undefined ? [] : [`--ticks=${opts.ticks}`]),
    ...(opts.seed === undefined ? [] : [`--seed=${opts.seed}`]),
    ...(opts.params ?? []).map((p) => `--param=${p}`),
  ];
  const run = (folder: string, out: string) => {
    const r = spawnSync(process.execPath, [dappleBin, "run", folder, "--out", out, ...flags], { encoding: "utf8" });
    const snapshot = r.status === 0 ? lastSnapshot(out) : null;
    return { snapshot: snapshot ?? "", transcript: join(out, "transcript.md"), ok: snapshot !== null, output: r.error?.message ?? (r.stdout + r.stderr).trim() };
  };
  const overlay = opts.thread !== undefined || opts.view !== undefined;
  const latest = join(localDir(dir, "render"), "latest");
  const plain = run(dir, resolve(overlay ? latest : opts.out ?? latest));
  if (!overlay || !plain.ok) return plain;
  // Keep sibling imports (including images) and all optional exports intact.
  const tmp = localDir(dir, "overlay", newId("o"));
  try {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile() && /\.(ts|json|png|jpe?g|webp)$/i.test(f.name)) {
        copyFileSync(join(dir, f.name), join(tmp, f.name === FIGURE_FILE ? "codapple-base-tea.ts" : f.name));
      }
    }
    writeFileSync(join(tmp, FIGURE_FILE), overlayFigure({ marks: opts.thread ? shownMarks(opts.thread) : [], kind: kindOf(info.kind), ...(opts.view && { view: opts.view }) }));
    refreshManifest(tmp);
    return run(tmp, resolve(opts.out ?? join(localDir(dir, "render"), opts.view ? "view" : "marked")));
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
      write: { type: "boolean" },
      inputs: { type: "string" },
      ticks: { type: "string" },
      moment: { type: "string" },
      message: { type: "string" },
      mark: { type: "string" },
      state: { type: "string" },
      seed: { type: "string" },
      param: { type: "string", multiple: true },
      full: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (command === undefined || command === "help" || v.help === true) {
    console.log(USAGE);
    return;
  }
  if (command === "migrate") {
    const { migrate } = await import("../node/migrate.js");
    const dir0 = resolve(need(args, 1, "a work directory")[0]!);
    const result = await migrate(dir0, v.write === true);
    console.log(result.report);
    if (!result.ok) process.exitCode = 1;
    // The studio's thumbnail is the latest render, and one from before the migration is in the old layout.
    if (result.ok && v.write === true) {
      try {
        const r = render(dir0);
        console.log(r.ok ? `Rendered ${r.snapshot}` : `Could not render the migrated work:\n${r.output}`);
      } catch (error) {
        console.log(`Could not render the migrated work: ${String(error)}`);
      }
    }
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
  if (!existsSync(join(dir, MANIFEST)) && mediumOf(readInfo(dir)) === "dapple") throw new UsageError("old work: run codapple migrate . to review the conversion");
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
      await message(dir, "agent", thread!, text.join(" "));
      return act(dir, thread!, "ask", "agent", "");
    }
    case "decline": {
      // The reason is a message (marks and all); the state change carries no note.
      const [thread, ...text] = need(args, 2, "a thread id and a reason");
      transition(findThread(dir, thread!), "decline", "agent");
      await message(dir, "agent", thread!, text.join(" "));
      return act(dir, thread!, "decline", "agent", "");
    }
    case "done": {
      // What was done is a message (its marks show on the canvas); the commit's subject is its first sentence.
      const [thread, ...text] = need(args, 2, "a thread id and what you did");
      const t = findThread(dir, thread!);
      transition(t, "done", "agent");
      const said = text.join(" ");
      parseMarkup(said, () => "check"); // a bad mark fails before anything is written
      await checkStateLinks(dir, said);
      const subject = commitSubject(said);
      // A drawing inside this one would never be listed or served: refuse, and say how to make one.
      const nested = nestedWorks(dir);
      if (nested.length > 0) throw new UsageError(`${nested.join(", ")} ${nested.length === 1 ? "is a drawing" : "are drawings"} inside this one, so ${t.id} is not done yet: drawings do not go inside drawings, and the studio never shows one there. Remove it, and make a new drawing with codapple studio new "Title" --medium dapple|svg --path <folder>/<name>, beside this one.`);
      // A drawing that does not build is not done.
      const check = render(dir, { verify: true });
      if (!check.ok) throw new UsageError(`the drawing does not render, so ${t.id} is not done yet:\n${check.output.split("\n").slice(-15).join("\n")}`);
      const commit = commitPaths(dir, `${subject}\n\n${subject === said.trim() ? "" : `${said}\n\n`}Thread ${t.id}: ${t.title}`, mediumOf(readInfo(dir)) === "svg" ? AGENT_PATHS : ["."]);
      appendEntry(dir, { type: "message", id: newId("m"), thread: t.id, by: "agent", ...parseMarkup(said, () => newId("k")) }, { commit });
      return act(dir, thread!, "done", "agent", "", commit);
    }
    case "resize": {
      // The source and the generated size move together.
      const [size] = need(args, 1, "a size, WxH");
      const m = /^(\d+)x(\d+)$/.exec(size!);
      const w = Number(m?.[1]);
      const h = Number(m?.[2]);
      if (m === null || w < 100 || h < 100 || w > 8000 || h > 8000) throw new UsageError(`resize takes WxH, each 100 to 8000, got "${size}"`);
      const info = readInfo(dir);
      const svg = mediumOf(info) === "svg";
      const figureFile = join(dir, drawingFile(mediumOf(info)));
      const figureBefore = readFileSync(figureFile, "utf8");
      const workRe = /^const WORK = \{[^}\n]*\};$/m;
      const metadata = join(dir, svg ? SVG_INFO : MANIFEST);
      const infoBefore = readFileSync(metadata, "utf8");
      try {
        if (svg) {
          writeFileSync(figureFile, resizeSvg(figureBefore, w, h));
          writeInfo(dir, { ...info, width: w, height: h });
        } else {
          if (!workRe.test(figureBefore)) throw new UsageError("resize needs a const WORK = { width, height }; line supplying size");
          writeFileSync(figureFile, figureBefore.replace(workRe, `const WORK = { width: ${w}, height: ${h} };`));
        }
        const check = render(dir, { verify: true });
        if (!check.ok) throw new Error(check.output);
        const after = readInfo(dir);
        if (after.width !== w || after.height !== h) throw new Error("size does not follow WORK");
      } catch (error) {
        writeFileSync(metadata, infoBefore);
        writeFileSync(figureFile, figureBefore);
        throw new UsageError(`could not resize to ${w}x${h}, so nothing changed: ${String(error)}`);
      }
      const commit = commitPaths(dir, `resize to ${w}×${h} (was ${info.width}×${info.height})`);
      console.log(`${w}x${h}; commit ${commit?.slice(0, 7)}`);
      return;
    }
    case "say": {
      const text = need(args, 1, "text").join(" ");
      const m = await message(dir, "agent", v.thread ?? newId("t"), text);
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
      if (v.mark !== undefined && !/^\d+$/.test(v.mark)) throw new UsageError(`--mark takes a mark's number, as in --mark 3; not ${v.mark}`);
      const r = render(dir, { ...(v.state !== undefined && { state: v.state }), ...(v.size !== undefined && { size: v.size }), ...(v.message !== undefined && { message: v.message }), ...(v.mark !== undefined && { mark: Number(v.mark) }), ...(v.param !== undefined && { params: v.param }), ...(v.seed !== undefined && { seed: v.seed }), ...(v.moment !== undefined && { moment: v.moment }), ...(v.inputs !== undefined && { inputs: v.inputs }), ...(v.ticks !== undefined && { ticks: v.ticks }), ...(v.out === undefined ? {} : { out: v.out }), ...(v.thread === undefined ? {} : { thread: findThread(dir, v.thread) }), ...(view === undefined ? {} : { view }) });
      if (!r.ok) {
        console.error(r.output);
        process.exitCode = 1;
      }
      console.log(r.snapshot === "" ? "no snapshot rendered" : r.snapshot);
      if (r.transcript !== "") console.log(`transcript: ${r.transcript}`);
      return;
    }
    case "tell": {
      const m = await message(dir, "person", v.thread ?? newId("t"), need(args, 1, "text").join(" "));
      console.log(m.thread);
      return;
    }
    case "reply": {
      const [thread, ...text] = need(args, 2, "a thread id and text");
      const t = findThread(dir, thread!);
      await message(dir, "person", thread!, text.join(" "));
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
