// The journal: a work's conversation and its annotations' states, one JSON
// entry per line in journal.jsonl, append-only (DESIGN.md, "The journal").
// Both sides only append, so neither overwrites the other; an annotation's
// state is folded from its entries.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const JOURNAL_FILE = "journal.jsonl";

export type Who = "person" | "agent";
export type Vec2 = [number, number];

/** Where an annotation or a message sits: a point, an area, a paint layer, or the whole work. */
export type Place =
  | { kind: "point"; at: Vec2 }
  | { kind: "area"; polygon: Vec2[] }
  | { kind: "layer"; layer: string }
  | { kind: "work" };

export type State = "open" | "working" | "question" | "done" | "declined" | "resolved";

/** A state change and what it means; `answer` and `reopen` lead back to `open`. */
export type Action = "claim" | "ask" | "answer" | "done" | "decline" | "accept" | "reopen";

type Base = { at: string; by: Who; commit: string | null };

export type Entry = Base &
  (
    | { type: "annotate"; id: string; place: Place; text: string }
    | { type: "reply"; id: string; text: string }
    | { type: "state"; id: string; action: Action; to: State; text?: string }
    | { type: "say"; text: string; id?: string; place?: Place }
    | { type: "show"; asset: string; text?: string; id?: string; place?: Place }
    | { type: "progress"; text: string }
  );

/** An entry as a caller writes it; `at` and `commit` are filled in on append. */
export type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "at" | "commit"> : never) : never;

/** Who may take each action, from which states, and where it leads. */
export const TRANSITIONS: Readonly<Record<Action, { by: Who; from: readonly State[]; to: State }>> = {
  claim: { by: "agent", from: ["open"], to: "working" },
  ask: { by: "agent", from: ["open", "working"], to: "question" },
  answer: { by: "person", from: ["question"], to: "open" },
  done: { by: "agent", from: ["open", "working"], to: "done" },
  decline: { by: "agent", from: ["open", "working", "question"], to: "declined" },
  accept: { by: "person", from: ["done"], to: "resolved" },
  reopen: { by: "person", from: ["done", "declined", "resolved"], to: "open" },
};

export type Message = { by: Who; at: string; text: string; commit: string | null; asset?: string; action?: Action };

export type Annotation = {
  id: string;
  place: Place;
  text: string;
  by: Who;
  at: string;
  state: State;
  /** The commit named by the latest `done`, if any. */
  doneCommit: string | null;
  thread: Message[];
};

export class JournalError extends Error {}

export function readJournal(dir: string): Entry[] {
  const path = join(dir, JOURNAL_FILE);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const entries: Entry[] = [];
  lines.forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      entries.push(JSON.parse(line) as Entry);
    } catch {
      // A torn last line (a write in progress) is skipped; anything else is damage.
      if (i < lines.length - 1 && lines.slice(i + 1).some((l) => l.trim() !== "")) {
        throw new JournalError(`${JOURNAL_FILE}:${i + 1} is not JSON`);
      }
    }
  });
  return entries;
}

/** Fold the entries into annotations, in the order they were made. */
export function annotations(entries: readonly Entry[]): Map<string, Annotation> {
  const out = new Map<string, Annotation>();
  for (const e of entries) {
    if (e.type === "annotate") {
      out.set(e.id, { id: e.id, place: e.place, text: e.text, by: e.by, at: e.at, state: "open", doneCommit: null, thread: [] });
      continue;
    }
    if (!("id" in e) || e.id === undefined) continue;
    const a = out.get(e.id);
    if (a === undefined) continue;
    const msg = (text: string, extra: Partial<Message> = {}): Message => ({ by: e.by, at: e.at, text, commit: e.commit, ...extra });
    if (e.type === "state") {
      a.state = e.to;
      if (e.action === "done") a.doneCommit = e.commit;
      a.thread.push(msg(e.text ?? "", { action: e.action }));
    } else if (e.type === "reply" || e.type === "say") {
      a.thread.push(msg(e.text));
    } else if (e.type === "show") {
      a.thread.push(msg(e.text ?? "", { asset: e.asset }));
    }
  }
  return out;
}

/** Check an action against the annotation's current state; returns the state it leads to. */
export function transition(a: Annotation, action: Action, by: Who): State {
  const rule = TRANSITIONS[action];
  if (rule.by !== by) throw new JournalError(`${action} is the ${rule.by}'s to take, not the ${by}'s`);
  if (!rule.from.includes(a.state)) {
    throw new JournalError(`cannot ${action} ${a.id}: it is ${a.state} (${action} takes ${rule.from.join(", ")})`);
  }
  return rule.to;
}

/** Append one entry as one line. A single small append is atomic on a local file system. */
export function appendEntry(dir: string, entry: NewEntry, commit: string | null, now: Date = new Date()): Entry {
  const full = { at: now.toISOString(), commit, ...entry } as Entry;
  appendFileSync(join(dir, JOURNAL_FILE), `${JSON.stringify(full)}\n`);
  return full;
}

/** A short random id; random rather than counted, so two sides annotating at once cannot collide. */
export function newId(): string {
  return `a-${Math.random().toString(36).slice(2, 8)}`;
}
