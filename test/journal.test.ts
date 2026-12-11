import assert from "node:assert/strict";
import { test } from "node:test";
import type { Action, Entry, MessageEntry, State, StateEntry, Who } from "../src/shared/journal.js";
import { JournalError, TRANSITIONS, openThreads, parseJournal, plainText, replyAction, threads, transition } from "../src/shared/journal.js";

let n = 0;
const at = (): string => new Date(Date.UTC(2026, 0, 1, 0, 0, n++)).toISOString();

function msg(thread: string, by: Who, text: string, extra: Partial<MessageEntry> = {}): MessageEntry {
  return { type: "message", id: `m${n}`, thread, by, parts: [{ text }], marks: [], at: at(), commit: null, ...extra };
}
function st(thread: string, action: Action, to: State, by: Who, commit: string | null = null): StateEntry {
  return { type: "state", thread, by, action, to, at: at(), commit };
}

test("threads fold messages and states in order of first appearance", () => {
  const entries: Entry[] = [
    msg("a", "person", "first"),
    msg("b", "person", "second"),
    st("a", "claim", "working", "agent"),
    msg("a", "agent", "on it"),
    st("a", "done", "done", "agent", "abc123"),
    { type: "progress", by: "agent", text: "x", at: at(), commit: null },
    st("ghost", "claim", "working", "agent"),
  ];
  const t = threads(entries);
  assert.deepEqual([...t.keys()], ["a", "b"]);
  const a = t.get("a")!;
  assert.equal(a.state, "done");
  assert.equal(a.title, "first");
  assert.equal(a.messages.length, 2);
  assert.equal(a.states.length, 2);
  assert.equal(a.doneCommit, "abc123");
  assert.equal(a.updated, entries[4]!.at);
  assert.equal(t.get("b")!.state, "open");
  assert.equal(t.get("b")!.doneCommit, null);
});

test("title is the first message's text cut to 80 chars", () => {
  const t = threads([msg("a", "person", "x".repeat(200))]);
  assert.equal(t.get("a")!.title.length, 80);
});

test("openThreads lists only open threads", () => {
  const es: Entry[] = [msg("a", "person", "1"), msg("b", "person", "2"), st("a", "claim", "working", "agent")];
  assert.deepEqual(openThreads(es).map((t) => t.id), ["b"]);
});

test("transition follows the table for every legal move", () => {
  for (const [action, rule] of Object.entries(TRANSITIONS) as [Action, (typeof TRANSITIONS)[Action]][]) {
    for (const from of rule.from) {
      assert.equal(transition({ id: "t", state: from }, action, rule.by), rule.to, `${action} from ${from}`);
    }
  }
});

test("transition refuses the wrong actor", () => {
  assert.throws(() => transition({ id: "t", state: "open" }, "claim", "person"), (e: Error) => e instanceof JournalError && e.message === "claim is the agent's to take, not the person's");
  assert.throws(() => transition({ id: "t", state: "done" }, "accept", "agent"), /accept is the person's to take, not the agent's/);
});

test("transition refuses the wrong state, naming the state and what is allowed", () => {
  assert.throws(() => transition({ id: "t-1", state: "resolved" }, "claim", "agent"), (e: Error) => e instanceof JournalError && e.message === "cannot claim t-1: it is resolved (claim takes open)");
  assert.throws(() => transition({ id: "t", state: "working" }, "claim", "agent"), /it is working/);
  assert.throws(() => transition({ id: "t", state: "open" }, "accept", "person"), /cannot accept t: it is open \(accept takes done\)/);
  assert.throws(() => transition({ id: "t", state: "open" }, "answer", "person"), /answer takes question/);
});

test("replyAction", () => {
  const expect: Record<State, Action | null> = { open: null, working: null, question: "answer", done: "reopen", declined: "reopen", resolved: "reopen" };
  for (const [s, a] of Object.entries(expect) as [State, Action | null][]) assert.equal(replyAction(s), a, s);
});

test("parseJournal reads lines, ignores blanks", () => {
  const a = msg("a", "person", "hi");
  const text = `${JSON.stringify(a)}\n\n${JSON.stringify(st("a", "claim", "working", "agent"))}\n`;
  const es = parseJournal(text);
  assert.equal(es.length, 2);
  assert.deepEqual(es[0], a);
  assert.deepEqual(parseJournal(""), []);
});

test("parseJournal skips a torn last line", () => {
  const good = JSON.stringify(msg("a", "person", "hi"));
  assert.equal(parseJournal(`${good}\n{"type":"mess`).length, 1);
  assert.equal(parseJournal(`${good}\n{"type":"mess\n\n`).length, 1);
});

test("parseJournal throws on a bad middle line, naming it", () => {
  const good = JSON.stringify(msg("a", "person", "hi"));
  assert.throws(() => parseJournal(`${good}\nnot json\n${good}\n`), (e: Error) => e instanceof JournalError && e.message === "journal line 2 is not JSON");
});

test("plainText shows marks by kind, images, collapses whitespace", () => {
  const m = {
    parts: [{ text: "put a castle " }, { mark: "k1" }, { text: "\n  and\n a road " }, { mark: "k2" }, { image: "assets/x.png" }, { mark: "gone" }],
    marks: [
      { id: "k1", shape: { kind: "point" as const, at: [1, 2] as [number, number] } },
      { id: "k2", shape: { kind: "path" as const, points: [[0, 0], [1, 1]] as [number, number][] } },
    ],
  };
  assert.equal(plainText(m), "put a castle [point] and a road [path][image][mark]");
});
