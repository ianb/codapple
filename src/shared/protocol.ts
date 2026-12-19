// What the server and the page say to each other. The server pushes events
// over one EventSource (`GET /events`); the page sends requests as JSON POSTs.
// Shared so both sides type-check against the same shapes.
import type { Manifest } from "@ianb/dapple/headless";
import type { Entry, FigureAt, InputLine, Mark, ParamValues, Part, SeenView, Speech } from "./journal.js";
import type { WorkInfo } from "./work.js";

export type Commit = { sha: string; at: string; subject: string };

/**
 * The figure as the page loads it. `version` is a hash of the last good
 * bundle and of the manifest fields a mount reads (served at
 * /figure.js?v=<version> and kept under .codapple/figures/, so a replay can
 * load the drawing the person saw): a new version mounts the figure again.
 * A change to the presets or the other authored fields alone keeps the
 * version, and the page takes the new manifest in place; `error` is set while the
 * latest edit fails to build, and the last good version stays shown.
 */
export type FigureState = {
  version: string;
  error?: string;
  /** The manifest as it is now. It can change under one version (see `version`'s note in server/main.ts). */
  manifest?: Manifest;
  /** Each preset's revision: a hash of its recipe and its inputs file. */
  presets?: Record<string, string>;
};
/**
 * A preset to save (a dapple manifest moment): the figure build it was recorded on, its name, and the recipe:
 * seed, position, starting params (with \`view\` for a figure that draws the view) and recorded inputs.
 */
/** A preset to delete, by name, on the figure build the page has. */
export type DeletePreset = { version: string; name: string };

export type SavePreset = { version: string; name: string; seed: number; at?: number; params: ParamValues; inputs: InputLine[] };

/** The figure state the page sends with a message: \`FigureAt\`, its recorded inputs as lines (the server saves them as a file). */
export type PostFigure = Omit<FigureAt, "replay"> & { replay: Omit<FigureAt["replay"], "inputs" | "tooLarge"> & { inputs: InputLine[] } };

/** A model the agent can run on; id "" is the engine's own default. */
export type AgentModel = { id: string; label: string };
export type AgentStatus = { adapter: string; networkSince?: number; running: boolean; detail?: string; model?: string; models?: AgentModel[] };

/** Everything the page needs to draw a work. */
export type WorkSnapshot = {
  /** Which work this is (a hash of its folder): state a page kept for another work is dropped. */
  id: string;
  info: WorkInfo;
  entries: Entry[];
  history: Commit[];
  figure: FigureState;
  agent: AgentStatus;
  /** The studio's title, when the work is one of a studio's (its page links back to the studio's front page). */
  studio?: string | null;
};

export type ServerEvent =
  | { type: "hello"; build: string; work: WorkSnapshot }
  /** New journal entries; `from` is the index of the first, so a page that already has some skips them. */
  | { type: "entries"; from: number; entries: Entry[] }
  | { type: "history"; history: Commit[] }
  | { type: "figure"; figure: FigureState }
  /** The work's info changed (a resize, a new title). */
  | { type: "info"; info: WorkInfo }
  | { type: "agent"; agent: AgentStatus }
  /** The page's code changed: reload (the page keeps its state across the reload). */
  | { type: "reload"; build: string }
  /** A development tool asks the page for its state; the page answers with POST /api/dev/answer. */
  | { type: "dev-request"; id: string; what: "state" | "log" };

export type PostMessage = { thread?: string; parts: Part[]; marks: Mark[]; speech?: Speech; figure?: PostFigure; view?: SeenView };
export type PostAction = { thread: string; action: "accept" | "close" };

/** One word of a transcript with its time in ms from the recording's start. */
export type Word = { text: string; start: number; end: number };
export type TranscribeResult = { text: string; words: Word[]; stt: string; audio: string };

/** A page's log batch: each record is a msg, an effect, or a console line, numbered per page session. */
export type ClientLogRecord = { session: string; seq: number; at: string; kind: "init" | "msg" | "effect" | "console" | "error"; data: unknown };
