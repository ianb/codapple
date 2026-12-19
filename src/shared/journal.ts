// The journal's vocabulary, shared by the server, the page and the CLI
// (DESIGN.md, "The journal"). Pure: no Node or DOM APIs, so the page bundles it.
//
// A message is commentary with marks inside it: text and pointing gestures
// interleaved, the way a person talks while pointing ("put the castle here
// [point], and run a road down to there [path]"). Every message belongs to a
// thread; a thread is the unit with a lifecycle (open, working, ...).

export type Who = "person" | "agent";

/**
 * Who a message is from, as every reader is told it: the person, an agent, or
 * the studio agent writing on the person's behalf. A message an agent wrote
 * is never shown as the person's own.
 */
export function author(m: Pick<MessageEntry, "by" | "via">): "person" | "agent" | "studio agent, for the person" {
  if (m.by === "agent") return "agent";
  return m.via === "studio" ? "studio agent, for the person" : "person";
}

/**
 * Who a message is from and how it came to be text, for an agent: a spoken
 * message is a transcript (by a model, with its punctuation), not words the
 * person wrote.
 */
export function authorLine(m: Pick<MessageEntry, "by" | "via" | "speech">): string {
  const who = author(m);
  if (m.speech === undefined) return who;
  const by = m.speech.stt === "live" ? "the browser's live speech recognition" : m.speech.stt;
  return `${who}, spoken (transcribed by ${by}; wording may be misheard, punctuation added by the transcriber)`;
}

/** The general chat: one long-lived thread for talk that is not about a place. */
export const CHAT_THREAD = "chat";
export type Vec2 = [number, number];

/** A pointing gesture in work coordinates. */
export type Shape =
  | { kind: "point"; at: Vec2 }
  | { kind: "path"; points: Vec2[] }
  | { kind: "area"; points: Vec2[] }
  | { kind: "arrow"; from: Vec2; to: Vec2 }
  /**
   * A brush stroke on one of the kind's layers: rough intent ("mountains
   * here"). Strokes are part of the message they were painted into, not a
   * saved layer; the agent puts what they mean into its figure. `erase`: the
   * person rubbed out this layer here ("no mountains here").
   */
  | { kind: "paint"; layer: string; size: number; points: Vec2[]; erase?: boolean }
  | { kind: "image"; src: string }
  /** A name to letter on the picture at a place ("call this Varrow"). */
  | { kind: "label"; at: Vec2; text: string };

/** Where a mark is, as one point: its place, or the middle of its points' bounds. */
export function shapeCenter(s: Exclude<Shape, { kind: "image" }>): Vec2 {
  const pts = s.kind === "point" || s.kind === "label" ? [s.at] : s.kind === "arrow" ? [s.from, s.to] : s.points;
  if (pts.length === 0) return [0, 0];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/**
 * A mark: a shape, and, while it waits in a recording, when it was made: `t`
 * when the gesture began and `end` when it ended (ms from the recording's
 * start). Voice uses them to set the mark among the words, and a gesture that
 * lasted while words were said becomes a span: the mark where it began, an
 * end part where it ended.
 */
export type Mark = {
  id: string;
  shape: Shape;
  t?: number;
  end?: number;
  /** Made while the figure was playing: the tick it was at when the gesture began. */
  tick?: number;
  /** With `tick`: the param values then, when they differ from the message's. */
  params?: ParamValues;
};

/** A figure's param values by name (never the host-owned \`view\`). */
export type ParamValues = Record<string, number | boolean | string>;

/**
 * The state of the live figure a message was sent on (DESIGN.md, "Presets,
 * time and state"). `tick` and `paused` only for a figure with time. `preset`:
 * the state was exactly that preset. `replay` is the recipe that reaches the
 * state again (a dapple moment's fields): the params the run started with, the
 * position `at`, and the recorded inputs, saved as a file in the work.
 */
export type FigureAt = {
  seed: number;
  tick?: number;
  paused?: boolean;
  params: ParamValues;
  preset?: string;
  replay: {
    at: number;
    /** False when the replay is one tick later than the state (inputs made while it waited at this tick, or tick 0). */
    exact: boolean;
    params: ParamValues;
    /** The recorded inputs, a path in the work; absent when there were none. */
    inputs?: string;
    /** The recording was larger than the server keeps: its size in bytes. The replay is then the ticks alone, with the params of the state as starting params. */
    tooLarge?: number;
    /** Pointer, wheel and pinch inputs left out, for a figure that draws the view: they depend on the window they were made in. */
    dropped?: number;
  };
};

/** One recorded input line (dapple's inputs file). */
export type InputLine = { type: string; tick?: number; name?: string; [key: string]: unknown };

/**
 * The inputs a replay can use anywhere. A figure that draws the view takes its pointer in window pixels and is told
 * the view as a param, so for one those lines are left out (`dropped` counts the pointer, wheel and pinch lines).
 */
export function portableInputs(inputs: readonly InputLine[], drawsView: boolean): { inputs: InputLine[]; dropped: number } {
  if (!drawsView) return { inputs: [...inputs], dropped: 0 };
  // (Only a text param \`view\` is the editor's; inputs-file lines carry the value's type.)
  const pointer = (e: InputLine): boolean => e.type.startsWith("mouse") || e.type === "wheel" || e.type === "pinch";
  return { inputs: inputs.filter((e) => !pointer(e) && !(e.type === "param" && e.name === "view")), dropped: inputs.filter(pointer).length };
}

/** A param's value as a short word: "on", "off", a number, a choice. */
function valueText(v: number | boolean | string): string {
  return typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "number" ? String(Math.round(v * 1000) / 1000) : v === "" ? '""' : oneLine(v);
}

/** Text from a figure (a param's value or label, a preset's name) on one line, so it cannot pass for a line of the conversation. */
export function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
}

/** What a param is called on the page: its label, or its name. */
type Named = Record<string, { label?: string; default?: unknown } | undefined>;

/**
 * A figure state in a few words, for the tag on a message: "storm" (a preset), or "tick 240 · paused · winds on".
 * Only params that differ from their defaults are named (all of them without `decl`), at most `max`.
 */
export function describeFigure(f: FigureAt, opts: { decl?: Named | undefined; max?: number } = {}): string {
  const changed = Object.entries(f.params ?? {}).filter(([name, v]) => opts.decl === undefined || opts.decl[name]?.default !== v);
  const max = opts.max ?? changed.length;
  const params = changed.slice(0, max).map(([name, v]) => `${oneLine(opts.decl?.[name]?.label ?? name)} ${valueText(v)}`);
  if (changed.length > max) params.push(`+${changed.length - max}`);
  return [...(f.preset === undefined ? [] : [`preset ${oneLine(f.preset)}`]), ...(f.tick === undefined ? [] : [`tick ${f.tick}`, f.paused === true ? "paused" : "playing"]), ...params].join(" · ");
}

/**
 * The recipe that replays a message's figure state (a dapple moment's fields; `inputs` a path in the work), or the
 * state at the tick a mark was made. A timed replay stops at `at`, having run `at + 1` ticks: a mark made at tick T
 * is the run of T ticks. Without the recorded inputs (too large to keep), the ticks alone from the state's params.
 */
export function replayRecipe(f: FigureAt, markTick?: number): { seed: number; at: number; params: ParamValues; inputs?: string } {
  const r = f.replay;
  const at = f.tick === undefined ? r.at : markTick === undefined ? (r.tooLarge === undefined ? r.at : Math.max(0, f.tick - 1)) : Math.max(0, markTick - 1);
  return { seed: f.seed, at, params: r.tooLarge === undefined ? r.params : f.params, ...(r.inputs === undefined ? {} : { inputs: r.inputs }) };
}

/** A view as the model holds it (the sheet's offset in screen pixels), from a figure's \`view\` param "x y scale"; null when it is not one. */
export function viewFromParam(param: unknown): { x: number; y: number; scale: number } | null {
  if (typeof param !== "string") return null;
  const [x, y, scale] = param.trim().split(/\s+/).map(Number);
  if (x === undefined || y === undefined || scale === undefined || ![x, y, scale].every(Number.isFinite) || scale <= 0) return null;
  return { scale, x: -x * scale + 0, y: -y * scale + 0 };
}

/** The `codapple render` flags that render a message's figure state, or a mark's (by its number) when it was made at another tick. */
export function stateFlags(message: string, mark?: number): string {
  return `--message ${message}${mark === undefined ? "" : ` --mark ${mark}`}`;
}

/**
 * One piece of a message: words, a mark (by id), the end of a mark's span (the
 * words between the mark and its end were said while the gesture went on), or
 * a picture (an asset path in the work).
 */
export type Part = { text: string } | { mark: string } | { end: string } | { image: string; caption?: string };

export type Speech = {
  /** The browser's live transcript, before the high-quality pass replaced it. */
  live: string;
  /** The high-quality transcript's service, or "live" when it fell back to the live text. */
  stt: string;
  /** The recording, an asset path in the work. */
  audio?: string;
};

export type State = "open" | "working" | "question" | "done" | "declined" | "resolved";

/** A state change; `answer` (a reply to a question) and `reopen` (a reply after done) lead back to open. */
export type Action = "claim" | "ask" | "answer" | "done" | "decline" | "accept" | "reopen" | "release" | "close";

type Base = { at: string; commit: string | null };

export type MessageEntry = Base & {
  type: "message";
  id: string;
  thread: string;
  by: Who;
  parts: Part[];
  marks: Mark[];
  speech?: Speech;
  /** What the person was looking at when they sent it (`SeenView`); missing in messages from before views were kept. */
  view?: SeenView;
  /** The live figure's state when this message was sent (a dapple figure's; missing in older messages). */
  figure?: FigureAt;
  /** Written by the studio's agent on the person's behalf (`codapple studio tell`), not typed by them. */
  via?: "studio";
};

/**
 * A view of the drawing: the work point at the top left of the window (`x`,
 * `y`), screen pixels per work unit (`scale`), and the window's size in screen
 * pixels. It shows the work from x to x + width / scale, y to y + height / scale.
 * A drawing that declares a text param \`view\` is given it as "x y scale" and
 * its canvas is the window; `codapple render --view` renders one.
 */
export type SeenView = { x: number; y: number; scale: number; width: number; height: number };

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;

/** A view as the drawing's \`view\` param gets it: "x y scale". */
export function viewParam(v: SeenView): string {
  return `${round(v.x, 1)} ${round(v.y, 1)} ${round(v.scale, 4)}`;
}

/** The `codapple render` flags that render a view as it was seen. */
export function viewFlags(v: SeenView): string {
  return `--view "${viewParam(v)}" --size ${Math.round(v.width)}x${Math.round(v.height)}`;
}

/** What a view shows, in work units, for people and agents: "x 120–480, y 300–900, zoom 2.5×". */
export function describeView(v: SeenView): string {
  const r = (n: number): number => Math.round(n);
  return `x ${r(v.x)}–${r(v.x + v.width / v.scale)}, y ${r(v.y)}–${r(v.y + v.height / v.scale)}, zoom ${round(v.scale, 2)}×`;
}

export type StateEntry = Base & { type: "state"; thread: string; by: Who; action: Action; to: State; note?: string };

/** What the agent is doing now; shown live, not kept in a thread. */
export type ProgressEntry = Base & { type: "progress"; by: "agent"; text: string; thread?: string };

/** The person's paint was committed (`commit` is that commit). Older works only: paint is now part of messages. */
export type PaintEntry = Base & { type: "paint"; by: "person"; summary: string };

/**
 * The agent from here on: its engine (claude, codex) and model ("" for the
 * engine's default; `label` names it as the menu did). The conversation shows
 * a break where it changed.
 */
export type AgentEntry = Base & { type: "agent"; by: "person"; engine: string; model: string; label: string };

export type Entry = MessageEntry | StateEntry | ProgressEntry | PaintEntry | AgentEntry;

/** The latest agent change in a journal, if any. */
export function lastAgent(entries: readonly Entry[]): AgentEntry | undefined {
  return entries.findLast((e): e is AgentEntry => e.type === "agent");
}

type Unstamped<E> = E extends Entry ? Omit<E, "at" | "commit"> : never;
export type NewEntry = Unstamped<Entry>;

/** Who may take each action, from which states, and where it leads. */
export const TRANSITIONS: Readonly<Record<Action, { by: Who; from: readonly State[]; to: State }>> = {
  // The agent stopped without finishing: the thread goes back to waiting for it.
  release: { by: "agent", from: ["working"], to: "open" },
  // The person closes a thread from any state, without waiting on the agent.
  close: { by: "person", from: ["open", "working", "question", "done", "declined"], to: "resolved" },
  claim: { by: "agent", from: ["open"], to: "working" },
  ask: { by: "agent", from: ["open", "working"], to: "question" },
  answer: { by: "person", from: ["question"], to: "open" },
  done: { by: "agent", from: ["open", "working"], to: "done" },
  decline: { by: "agent", from: ["open", "working", "question"], to: "declined" },
  accept: { by: "person", from: ["done"], to: "resolved" },
  reopen: { by: "person", from: ["done", "declined", "resolved"], to: "open" },
};

export type Thread = {
  id: string;
  /** The first message's text, for lists. */
  title: string;
  state: State;
  messages: MessageEntry[];
  /** Every state change, in order. */
  states: StateEntry[];
  /** The commit named by the latest `done`. */
  doneCommit: string | null;
  /** The latest entry's time. */
  updated: string;
};

export class JournalError extends Error {
  override name = "JournalError";
}

/** The words of a message, with each mark as `[kind]` and each picture as `[image]`: for titles and lists. */
export function plainText(m: Pick<MessageEntry, "parts" | "marks">): string {
  const marks = new Map(m.marks.map((k) => [k.id, k]));
  return m.parts
    // (A state link in an agent's text, [words](state:…), is its words: state-link.ts.)
    .map((p) => ("text" in p ? p.text.replace(/\[([^\]\n]*)\]\(state:[^)\s]*\)/g, "$1") : "mark" in p ? `[${marks.get(p.mark)?.shape.kind ?? "mark"}]` : "end" in p ? "" : "[image]"))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What a reply does to its thread's state when the person writes into it: an
 * answer to a question, a reopen after done/declined/resolved, nothing while
 * open or working.
 */
export function replyAction(state: State): Action | null {
  if (state === "question") return "answer";
  if (state === "done" || state === "declined" || state === "resolved") return "reopen";
  return null;
}

/** Each mark's number across a thread's messages (1, 2, …, in reading order), as chips and the canvas show it. */
export function markNumbers(messages: readonly { parts: readonly Part[]; marks?: readonly { id: string }[] }[], start = 0): Map<string, number> {
  // In the order the marks were made (a message's marks list), not where they sit in the words:
  // a mark put in earlier in the text must not renumber the ones already there.
  const n = new Map<string, number>();
  for (const m of messages) {
    const inText = new Set(m.parts.flatMap((p) => ("mark" in p ? [p.mark] : [])));
    const order = m.marks === undefined ? [...inText] : [...m.marks.map((k) => k.id).filter((id) => inText.has(id)), ...[...inText].filter((id) => !m.marks!.some((k) => k.id === id))];
    for (const id of order) if (!n.has(id)) n.set(id, start + n.size + 1);
  }
  return n;
}

/** Fold the entries into threads, in the order they started. */
export function threads(entries: readonly Entry[]): Map<string, Thread> {
  const out = new Map<string, Thread>();
  for (const e of entries) {
    if (e.type === "message") {
      let t = out.get(e.thread);
      if (t === undefined) {
        // A thread the agent starts (a remark, a suggestion) waits on the person, not on the agent.
        t = { id: e.thread, title: plainText(e).slice(0, 80), state: e.by === "agent" ? "done" : "open", messages: [], states: [], doneCommit: null, updated: e.at };
        out.set(e.thread, t);
      }
      t.messages.push(e);
      t.updated = e.at;
    } else if (e.type === "state") {
      const t = out.get(e.thread);
      if (t === undefined) continue;
      t.state = e.to;
      t.states.push(e);
      t.updated = e.at;
      if (e.action === "done") t.doneCommit = e.commit;
    }
  }
  return out;
}

/** Check an action against a thread's state; returns the state it leads to. */
export function transition(t: Pick<Thread, "id" | "state">, action: Action, by: Who): State {
  const rule = TRANSITIONS[action];
  if (rule.by !== by) throw new JournalError(`${action} is the ${rule.by}'s to take, not the ${by}'s`);
  if (!rule.from.includes(t.state)) {
    throw new JournalError(`cannot ${action} ${t.id}: it is ${t.state} (${action} takes ${rule.from.join(", ")})`);
  }
  return rule.to;
}

/** Parse journal text. A torn last line (a write in progress) is skipped; a bad line before the end is an error. */
export function parseJournal(text: string): Entry[] {
  const lines = text.split("\n");
  const entries: Entry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    try {
      entries.push(JSON.parse(line) as Entry);
    } catch {
      if (lines.slice(i + 1).some((l) => l.trim() !== "")) throw new JournalError(`journal line ${i + 1} is not JSON`);
    }
  }
  return entries;
}

/**
 * A drawing's one conversation, as the page shows it: every message, in time
 * order. New talk is all in the chat thread; a drawing from before that may
 * have other threads, and their messages are part of it too. Its state is
 * where the agent stands: working on something, waiting to start, asking, or
 * finished.
 */
export function conversation(entries: readonly Entry[]): Thread {
  const all = [...threads(entries).values()];
  const messages = all.flatMap((t) => t.messages).sort((a, b) => a.at.localeCompare(b.at));
  const states = all.flatMap((t) => t.states).sort((a, b) => a.at.localeCompare(b.at));
  const has = (s: State): boolean => all.some((t) => t.state === s);
  const state: State = has("working") ? "working" : has("open") ? "open" : has("question") ? "question" : all.length === 0 ? "resolved" : "done";
  return { id: CHAT_THREAD, title: "", state, messages, states, doneCommit: null, updated: messages.at(-1)?.at ?? "" };
}

/** Threads waiting on the agent. */
export function openThreads(entries: readonly Entry[]): Thread[] {
  return [...threads(entries).values()].filter((t) => t.state === "open");
}
