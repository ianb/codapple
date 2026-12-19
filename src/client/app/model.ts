// The page's model and messages (TEA, as in dapple): everything the page
// shows is a function of the Model, and the Model changes only by `update`
// folding a Msg. So a page's state can be dumped, replayed from its message
// log, and rendered exactly (`codapple dev state`, `dev replay`).
import type { Entry, Mark, ParamValues, Part, Shape, Vec2 } from "../../shared/journal.js";
import { CHAT_THREAD } from "../../shared/journal.js";
import type { Kind } from "../../shared/kinds.js";
import type { ServerEvent, FigureState, TranscribeResult, WorkSnapshot } from "../../shared/protocol.js";
import type { Stroke } from "../../shared/work.js";

/** The shapes the Point-at tools make (paint and label marks come from the paint and label tools). */
export type MarkShape = Exclude<Shape["kind"], "paint" | "label" | "image">;

export type Tool =
  | { mode: "paint"; layer: string; erase: boolean }
  | { mode: "mark"; shape: MarkShape }
  | { mode: "label" }
  /** The hand: a drag pans; a click goes to the drawing itself (its switches and controls) and makes no mark. */
  | { mode: "pan" };

export type View = { x: number; y: number; scale: number };

/** Where the live figure starts instead of its first image: a preset (a manifest moment), or the state a message was sent on. */
/** `state`: the query of a state link in an agent's reply (shared/state-link.ts), resolved against the figure as it is now. */
export type Start = { preset: string } | { message: string; mark?: string } | { state: string };

/** The figure's tick and params when a mark's gesture began, including paused gestures (live.ts `markPosition`). */
export type Playing = { tick: number; params: ParamValues };

/** A composer segment: words being typed, a mark placed while composing, or the end of a mark's span (from talking). */
export type Segment = { text: string } | { mark: string } | { end: string };

export type Recording = {
  /** ms on the page clock when recording started; marks are timed from here. */
  startedAt: number;
  live: { final: string; interim: string };
  state: "recording" | "transcribing";
  /** How long it ran, set when it stops; the live-text fallback spreads its words over this. */
  durationMs?: number;
  /** The tool before talking began, when talking changed it (a label or pan tool points while talking; paint and point tools stay). */
  toolBefore?: Tool;
  /** Send pressed while talking: the message goes as soon as its words are in. */
  sendWhenReady?: boolean;
};

export type Composer = {
  /** The thread being replied to; null starts a new one. */
  thread: string | null;
  segments: Segment[];
  marks: Mark[];
  recording: Recording | null;
  /** The live transcript the high-quality one replaced, kept with the message. */
  speech: { live: string; stt: string; audio?: string } | null;
  /** Where the caret is: a text segment and a character offset in it; a new mark goes there. null: at the end. */
  caret: { index: number; offset: number } | null;
  /** Bumped when the composer is emptied or refilled, so the editable spans are made afresh (they keep their own DOM text while focused). */
  gen: number;
};

/** A drag in progress on the canvas. */
export type Gesture =
  /** `t` is when the stroke began (page clock): while talking it places the stroke among the words. */
  | { kind: "paint"; stroke: Stroke; layer: string; t: number; playing?: Playing }
  | { kind: "mark"; shape: MarkShape; points: Vec2[]; t: number; playing?: Playing }
  /** `from` is in screen pixels: a pan moves the view by the pointer's screen travel. */
  | { kind: "pan"; from: Vec2; view: View };

export type Model = {
  /** This page session's id; with `seq`, every id the page makes is deterministic. */
  session: string;
  seq: number;
  connection: "connecting" | "live" | "lost";
  build: string | null;
  work: WorkSnapshot | null;
  kind: Kind | null;
  /**
   * The message being written, as it was before each change (typing, a mark
   * added or removed): one undo for both, so ⌘Z means the same in the text box
   * and on the canvas. Typing between spaces is one step.
   */
  undo: Composer[];
  /** Redo: each undone message (`before`), while the message is as that undo left it (`after`). */
  redo: { before: Composer; after: Composer }[];
  /** The last change was typing inside a word, so the next keystroke joins its undo step. */
  typing: boolean;
  tool: Tool;
  /** Brush diameter per layer. */
  sizes: Record<string, number>;
  gesture: Gesture | null;
  /** Where the pointer is, in work units, for the brush outline. */
  hover: Vec2 | null;
  view: View;
  /** A mark lit up for a moment after its chip was clicked. */
  flashMark: string | null;
  selectedMark?: string | null;
  /** The stage's size in screen px, reported by the view; the view is fitted to it until the person pans or zooms. */
  stage: { width: number; height: number } | null;
  fitted: boolean;
  layersShown: { paint: number; render: boolean };
  composer: Composer;
  /** The work this page's kept state belongs to (WorkSnapshot.id). */
  workId: string | null;
  /** Where the live figure was last asked to start: a preset, a message's state, or (null) its own first image. */
  start: Start | null;
  /** Counts those requests: asking for the same start again mounts the figure again. */
  startGen: number;
  /** A start asked of a build the page does not have yet (a preset just saved makes a new build): taken up when that build arrives. */
  pendingStart: { start: Start; version: string } | null;
  /** What the figure host last reported: the version it mounted, or why it failed. */
  figureRun: { version: string; ok: boolean; error?: string } | null;
  /** The side panel: the threads, or the general chat. */
  panel: "threads" | "chat";
  /** The thread whose marks are shown on the canvas and whose messages the panel shows. */
  focus: string | null;
  /** A commit being looked at instead of now (see Past). */
  past: Past | null;
  /** The mark under the pointer, on the canvas or as a chip: both light up, and the canvas shows the words around it. */
  hoverMark: string | null;
  /** The message under the pointer in the conversation: its marks show on the canvas while it is. */
  hoverMessage: string | null;
  /**
   * Messages whose marks are shown (true) or hidden (false) by the person's
   * choice; the rest follow the default: the latest exchange of the focused thread.
   */
  markToggles: Record<string, boolean>;
  /** A label being written at a point; done, it is a label mark in the message. */
  labelDraft: { at: Vec2; text: string; playing?: Playing } | null;
  toast: string | null;
  /** Requests in flight, by id, and what to do with the answer. */
  pending: Record<string, PendingKind>;
  /** History requests in flight, by request id: the commit each asked for. */
  pastRequests: Record<string, string>;
  /** Messages in flight, by request id: put back in the composer if the send fails. */
  unsent: Record<string, Composer>;
};

/**
 * History: the work as of a commit, instead of now. The conversation comes
 * from the commit, and the drawing is the figure as it was then (`figure`:
 * undefined while it loads, null when that commit had none).
 */
export type Past = {
  sha: string;
  entries: Entry[];
  figure?: FigureState | null;
};

export type PendingKind = "message" | "transcribe" | "accept" | "at" | "model";

export type Msg =
  | { type: "server"; event: ServerEvent }
  | { type: "connection"; state: "live" | "lost" }
  /** x, y are screen pixels from the stage's top left; update turns them into work units with the model's view. */
  /** `playing`, on a press: the live figure's tick and params then, when it has time and is not paused. */
  | { type: "pointer"; phase: "down" | "move" | "up" | "leave"; x: number; y: number; t: number; button?: number; shift?: boolean; playing?: Playing }
  | { type: "wheel"; x: number; y: number; dy: number; zoom: boolean; dx: number }
  | { type: "tool"; tool: Tool }
  | { type: "size"; layer: string; size: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "show"; paint?: number; render?: boolean }
  | { type: "viewReset" }
  | { type: "stageSize"; width: number; height: number }
  | { type: "composeText"; index: number; text: string }
  | { type: "pasteReady" }
  | { type: "pasteImage"; src: string; t: number }
  | { type: "composeRemoveMark"; mark: string }
  | { type: "composeThread"; thread: string | null }
  /** `t`: the page clock when pressed (ends a recording at that moment). */
  | { type: "send"; t?: number; keepFocus?: boolean }
  | { type: "focus"; thread: string | null }
  | { type: "panel"; panel: "threads" | "chat" }
  /** Choose the model this drawing's agent runs on ("" for the engine's default). */
  | { type: "chooseModel"; model: string }
  /** A mark's chip in the conversation was clicked: light it up and bring it near the middle of the view. */
  | { type: "showMark"; mark: string; shape: Shape }
  | { type: "flashEnd"; mark: string }
  | { type: "composeEnd" }
  | { type: "composeCaret"; index: number; offset: number }
  /** Start the live figure at a preset or a message's state (null: afresh). `failed`: the host could not start there, and says why. */
  /** `version`: the figure build the start is for, when it may not have arrived yet. */
  /** `gen`, with `failed`: the request (`startGen`) that failed. */
  | { type: "start"; start: Start | null; failed?: string; version?: string; gen?: number }
  | { type: "figureRun"; version: string; ok: boolean; error?: string }
  /** accept a done thread; close any thread the person no longer wants. */
  | { type: "accept"; thread: string; action?: "close" }
  | { type: "voiceStart"; t: number }
  /** The recorder really started (getUserMedia takes a moment): the audio's time zero, which marks are timed from. */
  | { type: "voiceStarted"; t: number }
  | { type: "voiceLive"; final: string; interim: string }
  | { type: "voiceStop"; t: number }
  | { type: "voiceCancel" }
  | { type: "voiceError"; message: string }
  | { type: "labelText"; text: string }
  /** `at`, when given, names the draft meant: a blur that comes after a click opened another draft does not commit the new one. */
  | { type: "labelCommit"; at?: Vec2 }
  | { type: "labelCancel" }
  | { type: "hoverMark"; mark: string | null }
  | { type: "hoverMessage"; message: string | null }
  | { type: "toggleMarks"; message: string; shown: boolean }
  | { type: "historyAt"; sha: string | null }
  /** One commit older (+1) or newer (-1); from now, older steps into history. Newer than the newest stays: back to now is its own act. */
  | { type: "historyStep"; delta: 1 | -1 }
  | { type: "key"; key: string; meta: boolean; shift: boolean; t?: number }
  | { type: "reply"; id: string; ok: boolean; data: unknown }
  | { type: "toast"; text: string | null };

/** Effects: what the page should do outside the model. Data, so tests read them and the log records them. */
export type Effect =
  | { type: "http"; id: string; method: "GET" | "POST"; path: string; body?: unknown }
  | { type: "upload"; id: string; path: string }
  | { type: "voice"; action: "start" | "stop" | "cancel" }
  | { type: "reload" }
  | { type: "devAnswer"; id: string; what: "state" | "log" }
  | { type: "focusComposer" }
  | { type: "later"; ms: number; msg: Msg };

export type Flags = { session: string };

export const EMPTY_COMPOSER: Composer = { thread: CHAT_THREAD, segments: [{ text: "" }], marks: [], recording: null, speech: null, caret: null, gen: 0 };

export function initModel(flags: Flags): Model {
  return {
    session: flags.session,
    seq: 0,
    connection: "connecting",
    build: null,
    work: null,
    kind: null,
    undo: [],
    redo: [],
    typing: false,
    tool: { mode: "mark", shape: "point" },
    sizes: {},
    gesture: null,
    hover: null,
    view: { x: 0, y: 0, scale: 1 },
    flashMark: null,
    stage: null,
    fitted: true,
    layersShown: { paint: 0.6, render: true },
    composer: EMPTY_COMPOSER,
    panel: "chat",
    workId: null,
    start: null,
    startGen: 0,
    pendingStart: null,
    figureRun: null,
    focus: CHAT_THREAD,
    past: null,
    hoverMark: null,
    hoverMessage: null,
    markToggles: {},
    labelDraft: null,
    toast: null,
    pending: {},
    pastRequests: {},
    unsent: {},
  };
}

/** The parts of what the composer holds, for sending. */
export function composerParts(c: Composer): Part[] {
  return c.segments.filter((s) => !("text" in s) || s.text !== "").map((s): Part => ("text" in s ? { text: s.text } : "mark" in s ? { mark: s.mark } : { end: s.end }));
}

/** The parts of the model a page keeps across a reload (the work itself comes again from the server). */
export function persisted(m: Model): Partial<Model> {
  return { seq: m.seq, tool: m.tool, sizes: m.sizes, view: m.view, fitted: m.fitted, composer: { ...m.composer, recording: null, marks: m.composer.marks.filter((k) => m.composer.segments.some((s) => "mark" in s && s.mark === k.id)) }, workId: m.workId, focus: m.focus, panel: m.panel, markToggles: m.markToggles };
}
