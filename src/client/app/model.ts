// The page's model and messages (TEA, as in dapple): everything the page
// shows is a function of the Model, and the Model changes only by `update`
// folding a Msg. So a page's state can be dumped, replayed from its message
// log, and rendered exactly (`codapple dev state`, `dev replay`).
import type { Entry, Mark, Part, Shape, Vec2 } from "../../shared/journal.js";
import type { Kind } from "../../shared/kinds.js";
import type { ServerEvent, SketchState, TranscribeResult, WorkSnapshot } from "../../shared/protocol.js";
import type { Paint, Stroke } from "../../shared/work.js";

/** The shapes the Point-at tools make (a paint mark comes from painting while talking). */
export type MarkShape = Exclude<Shape["kind"], "paint">;

export type Tool =
  | { mode: "paint"; layer: string; erase: boolean }
  | { mode: "mark"; shape: MarkShape }
  | { mode: "label" }
  | { mode: "pan" };

export type View = { x: number; y: number; scale: number };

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
  /** `t` is when the stroke began (page clock), for a stroke painted while talking. */
  | { kind: "paint"; stroke: Stroke; layer: string; t: number }
  | { kind: "mark"; shape: MarkShape; points: Vec2[]; t: number }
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
  /** The paint as the person has it now; saved after a pause (`savedPaint` is the server's). */
  paint: Paint;
  savedPaint: Paint;
  undo: Paint[];
  redo: Paint[];
  /** Page-clock ms of the last paint change, for the save debounce. */
  paintChangedAt: number | null;
  saving: boolean;
  tool: Tool;
  /** Brush diameter per layer. */
  sizes: Record<string, number>;
  gesture: Gesture | null;
  /** Where the pointer is, in work units, for the brush outline. */
  hover: Vec2 | null;
  view: View;
  /** The stage's size in screen px, reported by the view; the view is fitted to it until the person pans or zooms. */
  stage: { width: number; height: number } | null;
  fitted: boolean;
  layersShown: { paint: number; render: boolean };
  composer: Composer;
  /** The work this page's kept state belongs to (WorkSnapshot.id). */
  workId: string | null;
  /** What the sketch host last reported: the version it mounted, or why it failed. */
  sketchRun: { version: string; ok: boolean; error?: string } | null;
  /** The side panel: the threads, or the general chat. */
  panel: "threads" | "chat";
  /** The thread whose marks are shown on the canvas and whose messages the panel shows. */
  focus: string | null;
  /** A commit being looked at instead of now (see Past). */
  past: Past | null;
  /** A label being written at a point. */
  labelDraft: { at: Vec2; text: string; id: string | null } | null;
  toast: string | null;
  /** Requests in flight, by id, and what to do with the answer. */
  pending: Record<string, PendingKind>;
  /** History requests in flight, by request id: the commit each asked for. */
  pastRequests: Record<string, string>;
  /** Messages in flight, by request id: put back in the composer if the send fails. */
  unsent: Record<string, Composer>;
};

/**
 * History: the work as of a commit, instead of now. Paint and conversation come
 * from the commit, and the drawing is the sketch as it was then (`sketch`:
 * undefined while it loads, null when that commit had none). `awake` is
 * whether the scrub controls show: they fade after a pause and come back on a
 * move or a key; `wake` counts wakings, so only the latest pause fades them.
 */
export type Past = {
  sha: string;
  paint: Paint | null;
  entries: Entry[];
  sketch?: SketchState | null;
  awake: boolean;
  wake: number;
};

export type PendingKind = "paint" | "message" | "transcribe" | "accept" | "at";

export type Msg =
  | { type: "server"; event: ServerEvent }
  | { type: "connection"; state: "live" | "lost" }
  /** x, y are screen pixels from the stage's top left; update turns them into work units with the model's view. */
  | { type: "pointer"; phase: "down" | "move" | "up" | "leave"; x: number; y: number; t: number; button?: number; shift?: boolean }
  | { type: "wheel"; x: number; y: number; dy: number; zoom: boolean; dx: number }
  | { type: "tick"; t: number }
  | { type: "tool"; tool: Tool }
  | { type: "size"; layer: string; size: number }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "show"; paint?: number; render?: boolean }
  | { type: "viewReset" }
  | { type: "stageSize"; width: number; height: number }
  | { type: "composeText"; index: number; text: string }
  | { type: "composeRemoveMark"; mark: string }
  | { type: "composeThread"; thread: string | null }
  | { type: "send" }
  | { type: "focus"; thread: string | null }
  | { type: "panel"; panel: "threads" | "chat" }
  | { type: "composeCaret"; index: number; offset: number }
  | { type: "sketchRun"; version: string; ok: boolean; error?: string }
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
  | { type: "labelEdit"; id: string }
  | { type: "labelDelete"; id: string }
  | { type: "historyAt"; sha: string | null }
  /** One commit older (+1) or newer (-1); from now, older steps into history. Newer than the newest stays: back to now is its own act. */
  | { type: "historyStep"; delta: 1 | -1 }
  /** The scrub controls fade after a pause, unless woken since (`wake` names the pause). */
  | { type: "historyIdle"; wake: number }
  | { type: "key"; key: string; meta: boolean; shift: boolean }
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

export const EMPTY_COMPOSER: Composer = { thread: null, segments: [{ text: "" }], marks: [], recording: null, speech: null, caret: null, gen: 0 };

export function initModel(flags: Flags): Model {
  return {
    session: flags.session,
    seq: 0,
    connection: "connecting",
    build: null,
    work: null,
    kind: null,
    paint: { layers: {}, labels: [] },
    savedPaint: { layers: {}, labels: [] },
    undo: [],
    redo: [],
    paintChangedAt: null,
    saving: false,
    tool: { mode: "paint", layer: "land", erase: false },
    sizes: {},
    gesture: null,
    hover: null,
    view: { x: 0, y: 0, scale: 1 },
    stage: null,
    fitted: true,
    layersShown: { paint: 0.3, render: true },
    composer: EMPTY_COMPOSER,
    panel: "threads",
    workId: null,
    sketchRun: null,
    focus: null,
    past: null,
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
  return { seq: m.seq, tool: m.tool, sizes: m.sizes, view: m.view, fitted: m.fitted, layersShown: m.layersShown, composer: { ...m.composer, recording: null, marks: m.composer.marks.filter((k) => m.composer.segments.some((s) => "mark" in s && s.mark === k.id)) }, workId: m.workId, focus: m.focus, panel: m.panel, paint: m.paint, paintChangedAt: m.paintChangedAt };
}
