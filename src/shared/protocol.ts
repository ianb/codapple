// What the server and the page say to each other. The server pushes events
// over one EventSource (`GET /events`); the page sends requests as JSON POSTs.
// Shared so both sides type-check against the same shapes.
import type { Entry, Mark, Part, Speech } from "./journal.js";
import type { Paint, WorkInfo } from "./work.js";

export type Commit = { sha: string; at: string; subject: string };

/** The sketch as the page loads it: `version` changes on every rebuild; `error` when it failed to build. */
export type SketchState = { version: number; error?: string };

export type AgentStatus = { adapter: string; running: boolean; detail?: string };

/** Everything the page needs to draw a work. */
export type WorkSnapshot = {
  info: WorkInfo;
  paint: Paint;
  entries: Entry[];
  history: Commit[];
  sketch: SketchState;
  agent: AgentStatus;
};

export type ServerEvent =
  | { type: "hello"; build: string; work: WorkSnapshot }
  | { type: "entries"; entries: Entry[] }
  | { type: "paint"; paint: Paint; history: Commit[] }
  | { type: "history"; history: Commit[] }
  | { type: "sketch"; sketch: SketchState }
  | { type: "agent"; agent: AgentStatus }
  /** The page's code changed: reload (the page keeps its state across the reload). */
  | { type: "reload"; build: string }
  /** A development tool asks the page for its state; the page answers with POST /api/dev/answer. */
  | { type: "dev-request"; id: string; what: "state" | "log" };

export type PostMessage = { thread?: string; parts: Part[]; marks: Mark[]; speech?: Speech };
export type PostPaint = { paint: Paint };
export type PostAction = { thread: string; action: "accept" };

/** One word of a transcript with its time in ms from the recording's start. */
export type Word = { text: string; start: number; end: number };
export type TranscribeResult = { text: string; words: Word[]; stt: string; audio: string };

/** A page's log batch: each record is a msg, an effect, or a console line, numbered per page session. */
export type ClientLogRecord = { session: string; seq: number; at: string; kind: "init" | "msg" | "effect" | "console" | "error"; data: unknown };
