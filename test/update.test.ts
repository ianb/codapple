import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "../src/shared/journal.js";
import type { Effect, Model, Msg } from "../src/client/app/model.js";
import { composerParts, initModel } from "../src/client/app/model.js";
import { fitView, update } from "../src/client/app/update.js";
import { markNumbers } from "../src/shared/journal.js";
import type { ServerEvent, WorkSnapshot } from "../src/shared/protocol.js";

type Run = { m: Model; fx: Effect[] };

function snapshot(): WorkSnapshot {
  return {
    id: "work1",
    info: { kind: "map", title: "t", intention: "", width: 1200, height: 860 },
    entries: [],
    history: [],
    figure: { version: "abc123abc123" },
    agent: { adapter: "external", running: false },
  };
}
const hello = (build = "b1"): Msg => ({ type: "server", event: { type: "hello", build, work: snapshot() } satisfies ServerEvent });

/** Fold messages, returning the model and every effect they produced, in order. */
function fold(m: Model, msgs: Msg[]): Run {
  const fx: Effect[] = [];
  for (const msg of msgs) {
    const [next, e] = update(m, msg);
    m = next;
    fx.push(...e);
  }
  return { m, fx };
}
function ready(): Model {
  return fold(initModel({ session: "s" }), [hello(), { type: "stageSize", width: 1000, height: 800 }]).m;
}
/** Ready, with the view at scale 1 and no offset, so pointer pixels are work units. */
function plain(): Model {
  return { ...ready(), fitted: false, view: { scale: 1, x: 0, y: 0 } };
}
const paintLand: Msg = { type: "tool", tool: { mode: "paint", layer: "land", erase: false } };
const ptr = (phase: "down" | "move" | "up", x: number, y: number, t: number): Msg => ({ type: "pointer", phase, x, y, t });
const http = (fx: Effect[]) => fx.filter((e): e is Extract<Effect, { type: "http" }> => e.type === "http");

test("hello loads the work and fits the view", () => {
  const m = ready();
  assert.equal(m.connection, "live");
  assert.equal(m.kind?.id, "map");
  assert.deepEqual(m.tool, { mode: "mark", shape: "point" });
  assert.equal(m.build, "b1");
  assert.ok(m.view.scale > 0 && m.view.scale <= 2);
  // The sheet is centered in the stage.
  assert.ok(Math.abs(m.view.x - (1000 - 1200 * m.view.scale) / 2) < 1e-9);
});

test("a stroke is a paint mark in the message being written, at the caret; nothing is saved or sent", () => {
  const { m, fx } = fold(plain(), [paintLand, { type: "composeText", index: 0, text: "mountains" }, ptr("down", 10, 10, 100), ptr("move", 30, 30, 110), ptr("move", 31, 30, 115), ptr("up", 50, 50, 120)]);
  assert.equal(m.gesture, null);
  // The 1px step is dropped; up adds no point; the land brush is 60.
  assert.deepEqual(m.composer.marks, [{ id: "k-s-1", shape: { kind: "paint", layer: "land", size: 60, points: [[10, 10], [30, 30]] } }]);
  assert.deepEqual(m.composer.segments, [{ text: "mountains" }, { mark: "k-s-1" }, { text: " " }]);
  assert.deepEqual(http(fx), []);
  assert.deepEqual(fx, [{ type: "focusComposer" }]);
});

test("a map message can describe a line and a shape independently", () => {
  const { m } = fold(plain(), [
    { type: "composeText", index: 0, text: "Follow this path" },
    { type: "tool", tool: { mode: "paint", layer: "lines", erase: false } },
    ptr("down", 10, 20, 100), ptr("move", 70, 40, 120), ptr("up", 70, 40, 130),
    { type: "composeText", index: 2, text: " to the shop" },
    { type: "composeCaret", index: 2, offset: " to the shop".length },
    { type: "tool", tool: { mode: "paint", layer: "shapes", erase: false } },
    ptr("down", 85, 40, 200), ptr("up", 85, 40, 220),
  ]);
  assert.deepEqual(m.composer.marks.map((mark) => mark.shape), [
    { kind: "paint", layer: "lines", size: 6, points: [[10, 20], [70, 40]] },
    { kind: "paint", layer: "shapes", size: 32, points: [[85, 40]] },
  ]);
  assert.deepEqual(m.composer.segments, [
    { text: "Follow this path" }, { mark: m.composer.marks[0]!.id }, { text: " to the shop" }, { mark: m.composer.marks[1]!.id }, { text: " " },
  ]);
});

test("erase and layer/size choices shape the stroke", () => {
  const m = fold(plain(), [
    { type: "tool", tool: { mode: "paint", layer: "rivers", erase: true } },
    { type: "size", layer: "rivers", size: 9 },
    ptr("down", 5, 5, 0),
    ptr("up", 5, 5, 1),
  ]).m;
  assert.deepEqual(m.composer.marks[0]!.shape, { kind: "paint", layer: "rivers", size: 9, points: [[5, 5]], erase: true });
});

test("send posts the strokes with the message", () => {
  const a = fold(plain(), [paintLand, ptr("down", 1, 1, 0), ptr("move", 20, 20, 1), ptr("up", 20, 20, 2), { type: "send" }]);
  const posts = http(a.fx);
  assert.deepEqual(posts.map((e) => e.path), ["/api/message"]);
  const body = posts[0]!.body as { parts: unknown[]; marks: { shape: { kind: string } }[] };
  assert.deepEqual(body.marks.map((k) => k.shape.kind), ["paint"]);
  assert.deepEqual(a.m.composer.marks, []);
});

test("a failed message goes back in the composer", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "a tower" }, { type: "send" }]);
  const id = http(a.fx)[0]!.id;
  assert.equal(composerParts(a.m.composer).length === 0 || (composerParts(a.m.composer)[0] as { text: string }).text === "", true);
  const b = fold(a.m, [{ type: "reply", id, ok: false, data: { error: "connection refused" } }]);
  assert.deepEqual(composerParts(b.m.composer), [{ text: "a tower" }]);
  assert.match(b.m.toast ?? "", /back in the box/);
});

test("undo takes the newest stroke or mark out of the message; redo puts it back while nothing else changed", () => {
  const stroke = (t: number): Msg[] => [ptr("down", 1, 1, t), ptr("move", 20, 20, t + 1), ptr("up", 20, 20, t + 2)];
  const a = fold(plain(), [paintLand, ...stroke(0), markTool("point"), ptr("down", 5, 5, 10), ptr("up", 5, 5, 11), { type: "tool", tool: { mode: "paint", layer: "land", erase: false } }, ...stroke(100)]);
  assert.deepEqual(a.m.composer.marks.map((k) => k.shape.kind), ["paint", "point", "paint"]);
  const u = fold(a.m, [{ type: "undo" }, { type: "undo" }]);
  assert.deepEqual(u.m.composer.marks.map((k) => k.shape.kind), ["paint"]);
  assert.ok(!u.m.composer.segments.some((s) => "mark" in s && s.mark !== u.m.composer.marks[0]!.id));
  const r = fold(u.m, [{ type: "redo" }, { type: "redo" }]);
  assert.deepEqual(r.m.composer.marks, a.m.composer.marks);
  assert.deepEqual(r.m.composer.segments, a.m.composer.segments);
  assert.deepEqual(fold(r.m, [{ type: "redo" }]).m.composer.marks, a.m.composer.marks); // nothing left to redo
  // Typing after an undo clears the way back.
  const typed = fold(u.m, [{ type: "composeText", index: 0, text: "hm" }, { type: "redo" }]);
  assert.equal(typed.m.composer.marks.length, 1);
  assert.deepEqual(typed.m.redo, []);
  // Nothing to undo: nothing happens.
  assert.deepEqual(fold(plain(), [{ type: "undo" }]).m.composer, plain().composer);
});

test("Cmd-Z and Cmd-Shift-Z are undo and redo", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), { type: "key", key: "z", meta: true, shift: false }]);
  assert.deepEqual(a.m.composer.marks, []);
  const b = fold(a.m, [{ type: "key", key: "Z", meta: true, shift: true }]);
  assert.equal(b.m.composer.marks.length, 1);
});

const markTool = (shape: "point" | "path" | "area" | "arrow"): Msg => ({ type: "tool", tool: { mode: "mark", shape } });

test("a click with a mark tool adds a point mark and a mark segment", () => {
  const a = fold(plain(), [markTool("path"), ptr("down", 100, 120, 5), ptr("up", 101, 121, 6)]);
  const c = a.m.composer;
  assert.deepEqual(c.marks, [{ id: "k-s-0", shape: { kind: "point", at: [100, 120] } }]);
  assert.deepEqual(c.segments, [{ text: "" }, { mark: "k-s-0" }, { text: " " }]);
  assert.deepEqual(a.fx, [{ type: "focusComposer" }]);
});

test("a drag with the path tool gives a path mark; area and arrow likewise", () => {
  const p = fold(plain(), [markTool("path"), ptr("down", 0, 0, 0), ptr("move", 50, 0, 1), ptr("move", 50, 50, 2), ptr("up", 80, 80, 3)]).m;
  assert.deepEqual(p.composer.marks[0]!.shape, { kind: "path", points: [[0, 0], [50, 0], [50, 50], [80, 80]] });
  const ar = fold(plain(), [markTool("arrow"), ptr("down", 0, 0, 0), ptr("move", 30, 30, 1), ptr("up", 60, 40, 2)]).m;
  assert.deepEqual(ar.composer.marks[0]!.shape, { kind: "arrow", from: [0, 0], to: [60, 40] });
  const ae = fold(plain(), [markTool("area"), ptr("down", 0, 0, 0), ptr("move", 50, 0, 1), ptr("up", 50, 50, 2)]).m;
  assert.deepEqual(ae.composer.marks[0]!.shape, { kind: "area", points: [[0, 0], [50, 0], [50, 50]] });
});

test("composeText then send posts parts and marks in order and resets the composer", () => {
  const a = fold(plain(), [
    { type: "composeText", index: 0, text: "castle " },
    markTool("point"),
    ptr("down", 7, 8, 0),
    ptr("up", 7, 8, 1),
    { type: "composeText", index: 2, text: " and a road" },
    { type: "send" },
  ]);
  const posts = http(a.fx);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.path, "/api/message");
  assert.deepEqual(posts[0]!.body, {
    thread: "chat",
    parts: [{ text: "castle " }, { mark: "k-s-0" }, { text: " and a road" }],
    marks: [{ id: "k-s-0", shape: { kind: "point", at: [7, 8] } }],
    view: { x: 0, y: 0, scale: 1, width: 1000, height: 800 },
  });
  assert.deepEqual(a.m.composer.segments, [{ text: "" }]);
  assert.deepEqual(a.m.composer.marks, []);
  assert.equal(a.m.pending[posts[0]!.id], "message");
  // One conversation: the page stays on it.
  const b = fold(a.m, [{ type: "reply", id: posts[0]!.id, ok: true, data: { thread: "chat" } }]);
  assert.equal(b.m.focus, "chat");
  assert.equal(b.m.composer.thread, "chat");
});

test("everything is sent to the one conversation; an empty composer sends nothing", () => {
  const a = fold(plain(), [{ type: "send" }]);
  assert.deepEqual(a.fx, []);
  const b = fold(plain(), [{ type: "composeText", index: 0, text: "  " }, { type: "send" }]);
  assert.deepEqual(b.fx, []);
  const c = fold(plain(), [{ type: "composeThread", thread: "t-9" }, { type: "composeText", index: 0, text: "hi" }, { type: "send" }]);
  assert.deepEqual(http(c.fx)[0]!.body, { thread: "chat", parts: [{ text: "hi" }], marks: [], view: { x: 0, y: 0, scale: 1, width: 1000, height: 800 } });
});

test("a message keeps the view it was written in: the work point at the stage's top left and the zoom", () => {
  const zoomed = { ...plain(), view: { x: -100, y: -50, scale: 2 }, fitted: false };
  const a = fold(zoomed, [{ type: "composeText", index: 0, text: "this inlet" }, { type: "send" }]);
  assert.deepEqual((http(a.fx)[0]!.body as { view: unknown }).view, { x: 50, y: 25, scale: 2, width: 1000, height: 800 });
});

test("a mark alone is enough to send; removing a mark drops it and merges text", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "a" }, markTool("point"), ptr("down", 1, 1, 0), ptr("up", 1, 1, 0), { type: "composeText", index: 2, text: "b" }]);
  const b = fold(a.m, [{ type: "composeRemoveMark", mark: "k-s-0" }]);
  assert.deepEqual(b.m.composer.segments, [{ text: "ab" }]);
  assert.deepEqual(b.m.composer.marks, []);
});

test("send is ignored while recording", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "x" }, { type: "voiceStart", t: 0 }, { type: "send" }]);
  assert.deepEqual(http(a.fx), []);
});

function voiceRun(words: { text: string; start: number; end: number }[], live?: [string, string]): Run {
  const a = fold(plain(), [
    { type: "voiceStart", t: 1000 },
    ...(live === undefined ? [] : [{ type: "voiceLive", final: live[0], interim: live[1] } satisfies Msg]),
    markTool("point"),
    ptr("down", 40, 50, 2500),
    ptr("up", 40, 50, 2500),
    { type: "voiceStop", t: 4000 },
  ]);
  const up = a.fx.find((e) => e.type === "upload") as Extract<Effect, { type: "upload" }>;
  assert.equal(up.path, "/api/audio");
  return fold(a.m, [{ type: "reply", id: up.id, ok: true, data: { text: "", words, stt: "whisper", audio: "assets/a.webm" } }]);
}

test("voice: a mark made mid-recording lands between the words by time", () => {
  const words = [
    { text: "put", start: 0, end: 300 },
    { text: "a", start: 400, end: 500 },
    { text: "castle", start: 1400, end: 1800 },
    { text: "here", start: 1600, end: 2000 },
    { text: "please", start: 2500, end: 2900 },
  ];
  const { m, fx } = voiceRun(words);
  // Mark time is 2500 - 1000 = 1500: after "castle" (1400), before "here" (1600).
  assert.deepEqual(m.composer.segments, [{ text: "put a castle" }, { mark: "k-s-0" }, { text: " here please " }]);
  assert.equal(m.composer.recording, null);
  assert.deepEqual(m.composer.speech, { live: "", stt: "whisper", audio: "assets/a.webm" });
  // The mark's time is dropped once placed.
  assert.deepEqual(m.composer.marks, [{ id: "k-s-0", shape: { kind: "point", at: [40, 50] } }]);
  assert.deepEqual(fx, [{ type: "focusComposer" }]);
});

test("voice: recording marks are not put in the composer's segments while recording", () => {
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, markTool("point"), ptr("down", 1, 1, 1200), ptr("up", 1, 1, 1200)]);
  assert.deepEqual(a.m.composer.segments, [{ text: "" }]);
  assert.equal(a.m.composer.marks[0]!.t, 200);
  assert.deepEqual(a.fx.filter((e) => e.type === "focusComposer"), []);
});

test("voice: stop moves to transcribing with the duration and live text", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, { type: "voiceStart", t: 1000 }, { type: "voiceLive", final: "hello", interim: "wor" }, { type: "voiceStop", t: 4000 }]);
  const { toolBefore, ...recording } = a.m.composer.recording!;
  assert.deepEqual(recording, { startedAt: 1000, live: { final: "hello wor", interim: "" }, state: "transcribing", durationMs: 3000 });
  assert.ok(a.fx.some((e) => e.type === "upload")); // stop uploads the audio
  // The label tool came back when talking stopped.
  assert.deepEqual(a.m.tool, toolBefore);
  assert.equal(a.m.tool.mode, "label");
});

test("voice: while talking a label or pan tool points; a paint tool keeps painting", () => {
  for (const tool of [{ mode: "label" }, { mode: "pan" }] as const) {
    const a = fold(plain(), [{ type: "tool", tool }, { type: "voiceStart", t: 1000 }]);
    assert.deepEqual(a.m.tool, { mode: "mark", shape: "point" });
    const b = fold(a.m, [ptr("down", 50, 60, 1500), ptr("up", 50, 60, 1510)]);
    assert.deepEqual(b.m.composer.marks.map((k) => k.shape.kind), ["point"]);
  }
  const p = fold(plain(), [paintLand, { type: "voiceStart", t: 1000 }]);
  assert.equal(p.m.tool.mode, "paint");
  assert.equal(p.m.composer.recording!.toolBefore, undefined);
});

const said = [
  { text: "make", start: 0, end: 200 },
  { text: "the", start: 300, end: 400 },
  { text: "river", start: 500, end: 800 },
  { text: "wider", start: 900, end: 1200 },
  { text: "down", start: 1300, end: 1500 },
  { text: "to", start: 1600, end: 1700 },
  { text: "the", start: 1800, end: 1900 },
  { text: "sea", start: 2000, end: 2400 },
];

function transcribedWith(m: Model, words: typeof said): Run {
  const a = fold(m, [{ type: "voiceStop", t: 4000 }]);
  const up = a.fx.find((e) => e.type === "upload") as Extract<Effect, { type: "upload" }>;
  return fold(a.m, [{ type: "reply", id: up.id, ok: true, data: { text: "", words, stt: "parakeet", audio: "assets/a.webm" } }]);
}

test("voice: a stroke painted while talking is a mark spanning the words said as it was drawn", () => {
  // Talking starts at 1000; the stroke runs 1850..2850, so over "wider down to the" (900..1800 after the start).
  const a = fold(plain(), [paintLand, { type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1850), ptr("move", 40, 10, 2400), ptr("up", 80, 10, 2850)]);
  assert.deepEqual(a.m.composer.marks, [{ id: "k-s-1", shape: { kind: "paint", layer: "land", size: 60, points: [[10, 10], [40, 10]] }, t: 850, end: 1850 }]);
  const { m } = transcribedWith(a.m, said);
  assert.deepEqual(m.composer.segments, [{ text: "make the river" }, { mark: "k-s-1" }, { text: " wider down to the" }, { end: "k-s-1" }, { text: " sea " }]);
  // Placed: the times go.
  assert.deepEqual(Object.keys(m.composer.marks[0]!), ["id", "shape"]);
  // Sent, the end is a part of the message.
  const sent = fold(m, [{ type: "send" }]);
  const body = http(sent.fx).find((e) => e.path === "/api/message")!.body as { parts: unknown[] };
  assert.deepEqual(body.parts[3], { end: "k-s-1" });
});

test("voice: a dragged path spans words too; a quick dab is a mark alone", () => {
  const a = fold(plain(), [
    markTool("path"),
    { type: "voiceStart", t: 1000 },
    ptr("down", 0, 0, 1450), ptr("move", 50, 50, 1700), ptr("up", 90, 90, 2050),
    { type: "tool", tool: { mode: "paint", layer: "land", erase: false } },
    ptr("down", 5, 5, 3020), ptr("up", 5, 5, 3040),
  ]);
  const { m } = transcribedWith(a.m, said);
  const [path, dab] = m.composer.marks;
  assert.equal(path!.shape.kind, "path");
  assert.equal(dab!.shape.kind, "paint");
  assert.deepEqual(m.composer.segments, [{ text: "make the" }, { mark: path!.id }, { text: " river wider" }, { end: path!.id }, { text: " down to the sea" }, { mark: dab!.id }, { text: " " }]);
});

test("voice: undoing a stroke while talking takes its mark out; removing a mark chip takes its end", () => {
  const a = fold(plain(), [paintLand, { type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1100), ptr("move", 60, 10, 1200), ptr("up", 90, 10, 1300), { type: "undo" }]);
  assert.deepEqual(a.m.composer.marks, []);
  const b = fold(plain(), [paintLand, { type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1400), ptr("move", 60, 10, 1600), ptr("up", 90, 10, 2300)]);
  const { m } = transcribedWith(b.m, said);
  const id = m.composer.marks[0]!.id;
  assert.ok(m.composer.segments.some((s) => "end" in s));
  const c = fold(m, [{ type: "composeRemoveMark", mark: id }]);
  assert.ok(!c.m.composer.segments.some((s) => "end" in s || "mark" in s));
});

test("labels: a click elsewhere keeps the open label's text as a label mark; an empty label is dropped", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, ptr("down", 100, 100, 0), { type: "labelText", text: "Varrow" }, ptr("down", 400, 400, 10)]);
  assert.deepEqual(a.m.composer.marks.map((k) => k.shape), [{ kind: "label", at: [100, 100], text: "Varrow" }]);
  // The old input's blur names its own draft, so the new draft stays open.
  const b = fold(a.m, [{ type: "labelCommit", at: [100, 100] }]);
  assert.notEqual(b.m.labelDraft, null);
  const c = fold(b.m, [{ type: "labelCommit" }]);
  assert.equal(c.m.labelDraft, null);
  assert.equal(c.m.composer.marks.length, 1);
});

test("voice with zero words falls back to the live text spread over the duration", () => {
  const { m } = voiceRun([], ["castle here now", "ok"]);
  // Live text: 4 words, 750ms each; the mark at 1500 is not before the 3rd word (start 1500), so it follows it.
  assert.deepEqual(m.composer.segments, [{ text: "castle here now" }, { mark: "k-s-0" }, { text: " ok " }]);
  assert.deepEqual(m.composer.speech, { live: "castle here now ok", stt: "live", audio: "assets/a.webm" });
});

test("voice: a failed transcription falls back to the live text and toasts", () => {
  const a = fold(plain(), [{ type: "voiceStart", t: 0 }, { type: "voiceLive", final: "one two", interim: "" }, { type: "voiceStop", t: 2000 }]);
  const id = Object.keys(a.m.pending)[0]!;
  const b = fold(a.m, [{ type: "reply", id, ok: false, data: { error: "no key" } }]);
  assert.deepEqual(b.m.composer.segments, [{ text: "one two " }]);
  assert.equal(b.m.composer.speech?.stt, "live");
  assert.equal(b.m.toast, "transcribe: no key");
});

test("voice: typed text before recording stays in front; cancel drops timed marks", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "first" }, { type: "voiceStart", t: 0 }, markTool("point"), ptr("down", 1, 1, 10), ptr("up", 1, 1, 10), { type: "voiceCancel" }]);
  assert.equal(a.m.composer.recording, null);
  assert.deepEqual(a.m.composer.marks, []);
  assert.deepEqual(a.fx.at(-1), { type: "voice", action: "cancel" });
  const b = fold(plain(), [{ type: "composeText", index: 0, text: "first" }, { type: "voiceStart", t: 0 }, { type: "voiceStop", t: 1000 }]);
  const id = Object.keys(b.m.pending)[0]!;
  const c = fold(b.m, [{ type: "reply", id, ok: true, data: { text: "", words: [{ text: "second", start: 0, end: 5 }], stt: "w", audio: "a" } }]);
  assert.deepEqual(c.m.composer.segments, [{ text: "first second " }]);
});

test("labels: the label tool makes a draft; text and commit put a label mark in the message", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, ptr("down", 300, 200, 0)]);
  assert.deepEqual(a.m.labelDraft, { at: [300, 200], text: "" });
  const b = fold(a.m, [{ type: "labelText", text: "  Port Vell " }, { type: "labelCommit" }]);
  assert.equal(b.m.labelDraft, null);
  assert.deepEqual(b.m.composer.marks, [{ id: "k-s-0", shape: { kind: "label", at: [300, 200], text: "Port Vell" } }]);
  assert.deepEqual(b.m.composer.segments, [{ text: "" }, { mark: "k-s-0" }, { text: " " }]);
  assert.deepEqual(http(b.fx), []);
});

test("a hello of a different build after one was seen reloads; the same build does not", () => {
  const a = fold(plain(), [hello("b2")]);
  assert.deepEqual(a.fx, [{ type: "reload" }]);
  assert.equal(a.m.build, "b1");
  assert.deepEqual(fold(plain(), [hello("b1")]).fx, []);
  assert.deepEqual(fold(plain(), [{ type: "server", event: { type: "reload", build: "b3" } }]).fx, [{ type: "reload" }]);
});

test("hello keeps a half-written message across a reload of the same work, not of another", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1)]).m;
  assert.equal(fold(a, [hello()]).m.composer, a.composer);
  const other = { type: "server", event: { type: "hello", build: "b1", work: { ...snapshot(), id: "work2" } } } satisfies Msg;
  assert.deepEqual(fold(a, [other]).m.composer.marks, []);
});

test("server entries append to the work's entries", () => {
  const e: Entry = { type: "progress", by: "agent", text: "x", at: "t", commit: null };
  const a = fold(plain(), [{ type: "server", event: { type: "entries", from: 0, entries: [e] } }]);
  assert.deepEqual(a.m.work!.entries, [e]);
});

test("accept posts the action", () => {
  const a = fold(plain(), [{ type: "accept", thread: "t-1" }]);
  assert.deepEqual(http(a.fx).map((h) => [h.path, h.body]), [["/api/action", { thread: "t-1", action: "accept" }]]);
});

test("determinism: folding the same messages twice gives equal models", () => {
  const msgs: Msg[] = [
    hello(),
    { type: "stageSize", width: 900, height: 700 },
    ptr("down", 10, 10, 0),
    ptr("move", 60, 60, 1),
    ptr("up", 60, 60, 2),
    markTool("path"),
    ptr("down", 5, 5, 3),
    ptr("move", 90, 20, 4),
    ptr("up", 90, 90, 5),
    { type: "tool", tool: { mode: "label" } },
    ptr("down", 200, 200, 6),
    { type: "labelText", text: "Isle" },
    { type: "labelCommit" },
    { type: "composeText", index: 0, text: "hello" },
    { type: "send" },
  ];
  const a = fold(initModel({ session: "s" }), msgs);
  const b = fold(initModel({ session: "s" }), msgs);
  assert.deepEqual(a.m, b.m);
  assert.deepEqual(a.fx, b.fx);
  assert.equal(a.m.seq > 0, true);
});

test("a pan drag moves the view by the pointer's screen travel, at any scale", () => {
  // Zoomed in, so the picture is bigger than the stage and can move.
  const zoomed = fold(ready(), [{ type: "wheel", x: 400, y: 300, dx: 0, dy: -150, zoom: true }]).m;
  const start = { ...zoomed, tool: { mode: "pan" as const } };
  const before = start.view;
  const { m } = fold(start, [ptr("down", 100, 100, 1), ptr("move", 130, 90, 2), ptr("move", 160, 80, 3), ptr("up", 160, 80, 4)]);
  assert.ok(Math.abs(m.view.x - (before.x + 60)) < 1e-9);
  assert.ok(Math.abs(m.view.y - (before.y - 20)) < 1e-9);
  assert.equal(m.view.scale, before.scale);
});

test("zoom keeps the work point under the pointer, wheel after wheel", () => {
  let m = ready();
  const under = (mm: Model): [number, number] => [(400 - mm.view.x) / mm.view.scale, (300 - mm.view.y) / mm.view.scale];
  const at = under(m);
  m = fold(m, [{ type: "wheel", x: 400, y: 300, dx: 0, dy: -40, zoom: true }, { type: "wheel", x: 400, y: 300, dx: 0, dy: -40, zoom: true }]).m;
  const after = under(m);
  assert.ok(Math.abs(after[0] - at[0]) < 1e-9 && Math.abs(after[1] - at[1]) < 1e-9);
});

test("a mark goes in at the caret, splitting the text, and the caret follows it", () => {
  const a = fold(plain(), [
    { type: "composeText", index: 0, text: "a castle and a road" },
    { type: "composeCaret", index: 0, offset: 8 },
    { type: "tool", tool: { mode: "mark", shape: "point" } },
    ptr("down", 10, 10, 0),
    ptr("up", 10, 10, 5),
  ]);
  assert.deepEqual(a.m.composer.segments, [{ text: "a castle" }, { mark: "k-s-0" }, { text: " and a road" }]);
  assert.deepEqual(a.m.composer.caret, { index: 2, offset: 1 });
});

function withHistory(): Model {
  const m = plain();
  const history = ["c3", "c2", "c1"].map((sha, i) => ({ sha, at: `2026-12-11T1${4 - i}:00:00Z`, subject: `commit ${sha}` }));
  return { ...m, work: { ...m.work!, history } };
}
const key = (k: string, meta = false, shift = false): Msg => ({ type: "key", key: k, meta, shift });
const atReply = (fx: Effect[], figure: unknown = { version: "old0old0old0" }) => {
  const req = http(fx).find((e) => e.path.startsWith("/api/at/"))!;
  return { type: "reply", id: req.id, ok: true, data: { paint: { layers: {}, labels: [] }, entries: [], figure } } satisfies Msg;
};

test("history: ← from now steps to the newest commit and asks for it; ← and → step; → at the newest stays in history", () => {
  const a = fold(withHistory(), [key("ArrowLeft")]);
  assert.equal(a.m.past!.sha, "c3");
  assert.deepEqual(http(a.fx).map((e) => e.path), ["/api/at/c3"]);
  const b = fold(a.m, [atReply(a.fx), key("ArrowLeft"), key("ArrowLeft"), key("ArrowLeft")]);
  assert.equal(b.m.past!.sha, "c1"); // the oldest stops there
  // The drawing from before stays shown while the next commit's loads.
  assert.deepEqual(b.m.past!.figure, { version: "old0old0old0" });
  const c = fold(b.m, [key("ArrowRight"), key("ArrowRight"), key("ArrowRight")]);
  assert.equal(c.m.past!.sha, "c3");
  assert.notEqual(c.m.past, null); // back to now is its own act
  assert.equal(fold(c.m, [key("Escape")]).m.past, null);
  assert.equal(fold(c.m, [{ type: "historyAt", sha: null }]).m.past, null);
});

test("history: a late answer for a commit stepped past is dropped; the canvas does not paint or mark", () => {
  const a = fold(withHistory(), [{ type: "historyStep", delta: 1 }]);
  const b = fold(a.m, [{ type: "historyStep", delta: 1 }, atReply(a.fx, { version: "c3c3c3c3c3c3" })]);
  assert.equal(b.m.past!.sha, "c2");
  assert.equal(b.m.past!.figure, undefined);
  const c = fold(b.m, [ptr("down", 10, 10, 0), ptr("move", 50, 50, 10), ptr("up", 50, 50, 20)]);
  assert.deepEqual(c.m.composer.marks, []);
});

test("Enter sends the message from outside the text box; not in history, not with a modifier", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), key("Enter")]);
  assert.deepEqual(http(a.fx).map((e) => e.path), ["/api/message"]);
  const b = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), { type: "key", key: "Enter", meta: false, shift: true }]);
  assert.deepEqual(http(b.fx), []);
  assert.deepEqual(http(fold(plain(), [key("Enter")]).fx), []); // nothing to send
});

test("hovering a mark (on the canvas or as a chip) is one state", () => {
  const a = fold(plain(), [{ type: "hoverMark", mark: "k1" }]);
  assert.equal(a.m.hoverMark, "k1");
  assert.equal(fold(a.m, [{ type: "hoverMark", mark: "k1" }]).m, a.m);
  assert.equal(fold(a.m, [{ type: "hoverMark", mark: null }]).m.hoverMark, null);
});

test("the view stops at the picture: no zooming out past fit, no panning past the edges", () => {
  const m0 = ready();
  const fit = fitView(m0);
  const out = fold(m0, [{ type: "wheel", x: 400, y: 300, dx: 0, dy: 400, zoom: true }]).m;
  assert.deepEqual(out.view, fit);
  const panned = fold(m0, [{ type: "wheel", x: 0, y: 0, dx: 500, dy: -500, zoom: false }]).m;
  assert.deepEqual(panned.view, fit); // it fits, so it stays centered
  const zin = fold(m0, [{ type: "wheel", x: 400, y: 300, dx: 0, dy: -200, zoom: true }]).m;
  const far = fold(zin, [{ type: "wheel", x: 0, y: 0, dx: -5000, dy: -5000, zoom: false }]).m;
  assert.equal(far.view.x, 20);
  assert.equal(far.view.y, 20);
  const w = far.work!.info;
  const other = fold(zin, [{ type: "wheel", x: 0, y: 0, dx: 5000, dy: 5000, zoom: false }]).m;
  assert.ok(Math.abs(other.view.x + w.width * other.view.scale - (far.stage!.width - 20)) < 1e-9);
});

test("marks are numbered in the order made, wherever they sit in the words", () => {
  const nums = markNumbers([{ parts: [{ mark: "b" }, { text: "x" }, { mark: "a" }], marks: [{ id: "a" }, { id: "b" }] }]);
  assert.deepEqual([...nums], [["a", 1], ["b", 2]]);
});

test("one undo for the message: words and marks, in the order they were made", () => {
  let m = plain();
  m = fold(m, [{ type: "composeText", index: 0, text: "hello " }, { type: "composeText", index: 0, text: "hello wor" }, { type: "composeText", index: 0, text: "hello world" }]).m;
  m = fold(m, [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1)]).m;
  assert.equal(m.composer.marks.length, 1);
  m = fold(m, [key("z", true)]).m; // the mark
  assert.equal(m.composer.marks.length, 0);
  assert.equal(composerParts(m.composer).map((p) => ("text" in p ? p.text : "")).join(""), "hello world");
  m = fold(m, [key("z", true)]).m; // "world", one step
  assert.equal(composerParts(m.composer).map((p) => ("text" in p ? p.text : "")).join(""), "hello ");
  m = fold(m, [key("z", true, true)]).m; // redo
  assert.equal(composerParts(m.composer).map((p) => ("text" in p ? p.text : "")).join(""), "hello world");
  m = fold(m, [key("z", true, true)]).m;
  assert.equal(m.composer.marks.length, 1);
});

test("redo survives the caret being put back after an undo", () => {
  let m = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), key("z", true)]).m;
  assert.equal(m.composer.marks.length, 0);
  m = fold(m, [{ type: "composeCaret", index: 0, offset: 0 }, key("z", true, true)]).m;
  assert.equal(m.composer.marks.length, 1);
});

test("a message's marks: hovering it, and showing or hiding them, are page state", () => {
  let m = fold(plain(), [{ type: "hoverMessage", message: "e1" }]).m;
  assert.equal(m.hoverMessage, "e1");
  m = fold(m, [{ type: "toggleMarks", message: "e1", shown: false }, { type: "hoverMessage", message: null }]).m;
  assert.deepEqual(m.markToggles, { e1: false });
  assert.equal(m.hoverMessage, null);
});

test("voice: a point is the moment it was let go, with no span", () => {
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, markTool("point"), ptr("down", 1, 1, 1200), ptr("up", 1, 1, 1900)]);
  assert.equal(a.m.composer.marks[0]!.t, 900);
  assert.equal(a.m.composer.marks[0]!.end, undefined);
});

test("voice: send while talking stops the mic, then sends once the words are in", () => {
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, markTool("point"), ptr("down", 40, 50, 2500), ptr("up", 40, 50, 2500), { type: "send", t: 4000 }]);
  assert.equal(a.m.composer.recording?.state, "transcribing");
  assert.equal(a.m.composer.recording?.durationMs, 3000);
  assert.deepEqual(http(a.fx), []);
  // Pressing again while it transcribes does nothing more.
  assert.deepEqual(fold(a.m, [{ type: "send", t: 4100 }]).fx, []);
  const up = a.fx.find((e) => e.type === "upload") as Extract<Effect, { type: "upload" }>;
  const b = fold(a.m, [{ type: "reply", id: up.id, ok: true, data: { text: "", words: [{ text: "here", start: 1000, end: 1400 }], stt: "whisper", audio: "assets/a.webm" } }]);
  const posts = http(b.fx);
  assert.equal(posts.length, 1);
  assert.deepEqual((posts[0]!.body as { parts: unknown[] }).parts, [{ text: "here" }, { mark: "k-s-0" }]);
  assert.equal(b.m.composer.recording, null);
});

test("voice: when transcription fails after send, the live words go", () => {
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, { type: "voiceLive", final: "a hill", interim: "" }, { type: "send", t: 3000 }]);
  const up = a.fx.find((e) => e.type === "upload") as Extract<Effect, { type: "upload" }>;
  const b = fold(a.m, [{ type: "reply", id: up.id, ok: false, data: "boom" }]);
  assert.equal(http(b.fx).length, 1);
});

test("clicking a mark's chip pans it toward the middle and lights it for a moment", () => {
  const a = fold(plain(), [{ type: "showMark", mark: "k-9", shape: { kind: "point", at: [900, 700] } }]);
  assert.equal(a.m.flashMark, "k-9");
  // Stage 1000x800 at scale 1: the point would sit at the middle, as far as the picture's edges allow.
  assert.ok(a.m.view.x < 0 && a.m.view.y < 0, JSON.stringify(a.m.view));
  const b = fold(a.m, [{ type: "flashEnd", mark: "k-9" }]);
  assert.equal(b.m.flashMark, null);
});

test("the hand pans on a drag and makes no marks", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "pan" } }, ptr("down", 10, 10, 0), ptr("move", 50, 50, 10), ptr("up", 50, 50, 20)]);
  assert.deepEqual(a.m.composer.marks, []);
  assert.equal(a.m.gesture, null);
});

test("a start belongs to its build: a new build starts afresh, the same build pushed again keeps it; asking again mounts again", () => {
  const work = snapshot();
  const start = { at: 0 };
  work.figure.manifest = { moments: { start }, preview: "start" };
  const live = fold(initModel({ session: "s" }), [
    { type: "server", event: { type: "hello", build: "b1", work } },
    { type: "figureRun", version: work.figure.version, ok: true },
  ]).m;
  const Lit = { inputs: "preset-123-inputs.json", seed: 42, at: 14 };
  const figure = { version: "def456def456", manifest: { moments: { start, Lit }, preview: "start" } };
  const push: Msg = { type: "server", event: { type: "figure", figure } };
  const kept = fold(live, [{ type: "start", start: { preset: "start" } }, push]).m;
  assert.deepEqual(Object.keys(kept.work!.figure.manifest!.moments!), ["start", "Lit"]);
  assert.equal(kept.start, null);
  const chosen = fold(kept, [{ type: "start", start: { preset: "Lit" } }, push]).m;
  assert.deepEqual(chosen.start, { preset: "Lit" });
  const again = fold(chosen, [{ type: "start", start: { preset: "Lit" } }]).m;
  assert.equal(again.startGen, chosen.startGen + 1);
  // A start the figure could not take: afresh, with why.
  const failed = fold(again, [{ type: "start", start: null, failed: "Could not start at the preset “Lit”: no" }]).m;
  assert.equal(failed.start, null);
  assert.match(failed.toast ?? "", /Could not start/);
});

test("a mark begun while the figure plays keeps its tick and params; a message leaves the figure's state to the post", () => {
  const playing = { tick: 240, params: { wind: 2 } };
  const point = fold(plain(), [{ type: "tool", tool: { mode: "mark", shape: "point" } }, { type: "pointer", phase: "down", x: 100, y: 100, t: 0, playing }, ptr("up", 100, 100, 5)]).m;
  assert.deepEqual({ tick: point.composer.marks[0]!.tick, params: point.composer.marks[0]!.params }, playing);
  const stroke = fold(plain(), [{ type: "pointer", phase: "down", x: 10, y: 10, t: 0, playing }, ptr("move", 60, 60, 10), ptr("up", 60, 60, 20)]).m;
  assert.equal(stroke.composer.marks[0]!.tick, 240);
  const paused = fold(plain(), [ptr("down", 10, 10, 0), ptr("move", 60, 60, 10), ptr("up", 60, 60, 20)]).m;
  assert.equal(paused.composer.marks[0]!.tick, undefined);
  const label = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, { type: "pointer", phase: "down", x: 100, y: 100, t: 0, playing }, { type: "labelText", text: "Varrow" }, { type: "labelCommit" }]).m;
  assert.equal(label.composer.marks[0]!.tick, 240);
  const body = http(fold(point, [{ type: "composeText", index: 0, text: "this" }, { type: "send" }]).fx)[0]!.body as { marks: { tick?: number }[]; figure?: unknown };
  assert.equal(body.marks[0]!.tick, 240);
  assert.equal(body.figure, undefined);
});

test("starting at a state with a view moves the editor's view there, for a figure that draws the view", () => {
  const work = snapshot();
  work.figure.manifest = { accepts: { params: { view: { type: "text", default: "" } } }, moments: { bay: { params: { view: "300 200 2" } }, plain: { at: 0 } } };
  work.entries = [{ type: "message", id: "m1", thread: "chat", by: "person", at: "2026-12-14T00:00:00Z", commit: null, parts: [{ text: "here" }], marks: [], view: { x: 100, y: 50, scale: 1.5, width: 800, height: 600 }, figure: { seed: 1, params: {}, replay: { at: 0, exact: true, params: {} } } }];
  const base = fold(initModel({ session: "s" }), [{ type: "server", event: { type: "hello", build: "b1", work } }, { type: "stageSize", width: 800, height: 600 }]).m;
  const bay = fold(base, [{ type: "start", start: { preset: "bay" } }]).m;
  assert.deepEqual(bay.view, { scale: 2, x: -600, y: -400 });
  assert.equal(bay.fitted, false);
  assert.deepEqual(fold(base, [{ type: "start", start: { preset: "plain" } }]).m.view, base.view);
  assert.deepEqual(fold(base, [{ type: "start", start: { message: "m1" } }]).m.view, { scale: 1.5, x: -150, y: -75 });
});

test("a start asked ahead of its build waits for that build, through other pushes and a reconnect, unless another is asked for", () => {
  const work = snapshot();
  const start = { at: 0 };
  const Lit = { seed: 42, at: 14 };
  work.figure.manifest = { moments: { start }, preview: "start" };
  const live = fold(initModel({ session: "s" }), [{ type: "server", event: { type: "hello", build: "b1", work } }]).m;
  const next = { version: "def456def456", manifest: { moments: { start, Lit }, preview: "start" } };
  const reply: Msg = { type: "start", start: { preset: "Lit" }, version: next.version };
  const old: Msg = { type: "server", event: { type: "figure", figure: work.figure } };
  const push: Msg = { type: "server", event: { type: "figure", figure: next } };
  const hello: Msg = { type: "server", event: { type: "hello", build: "b1", work: { ...work, figure: next } } };
  // Either order; a repeat of the old build in between; a reconnect that brings the new build.
  for (const order of [[reply, push], [push, reply], [reply, old, push], [reply, hello]]) {
    const m = fold(live, order).m;
    assert.deepEqual([m.start, m.pendingStart, m.work!.figure.version], [{ preset: "Lit" }, null, next.version]);
  }
  // Another start asked for meanwhile is the one that stands.
  const other = fold(live, [reply, { type: "start", start: { preset: "start" } }, push]).m;
  assert.deepEqual([other.start, other.pendingStart], [null, null]);
  // A reconnect to another build drops a start that was of the old one.
  assert.equal(fold(live, [{ type: "start", start: { preset: "start" } }, hello]).m.start, null);
  // A failure of a start since replaced changes nothing.
  const two = fold(live, [{ type: "start", start: { preset: "start" } }, { type: "start", start: { preset: "start" } }]).m;
  assert.deepEqual(fold(two, [{ type: "start", start: null, failed: "no", gen: two.startGen - 1 }]).m.start, { preset: "start" });
  assert.equal(fold(two, [{ type: "start", start: null, failed: "no", gen: two.startGen }]).m.start, null);
});
