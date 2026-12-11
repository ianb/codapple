import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "../src/shared/journal.js";
import type { Effect, Model, Msg } from "../src/client/app/model.js";
import { composerParts, initModel } from "../src/client/app/model.js";
import { HISTORY_FADE_MS, update } from "../src/client/app/update.js";
import type { ServerEvent, WorkSnapshot } from "../src/shared/protocol.js";

type Run = { m: Model; fx: Effect[] };

function snapshot(): WorkSnapshot {
  return {
    id: "work1",
    info: { kind: "map", title: "t", intention: "", width: 1200, height: 860 },
    paint: { layers: {}, labels: [] },
    entries: [],
    history: [],
    sketch: { version: "abc123abc123" },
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
const ptr = (phase: "down" | "move" | "up", x: number, y: number, t: number): Msg => ({ type: "pointer", phase, x, y, t });
const http = (fx: Effect[]) => fx.filter((e): e is Extract<Effect, { type: "http" }> => e.type === "http");

test("hello loads the work and fits the view", () => {
  const m = ready();
  assert.equal(m.connection, "live");
  assert.equal(m.kind?.id, "map");
  assert.equal(m.build, "b1");
  assert.ok(m.view.scale > 0 && m.view.scale <= 2);
  // The sheet is centered in the stage.
  assert.ok(Math.abs(m.view.x - (1000 - 1200 * m.view.scale) / 2) < 1e-9);
});

test("a paint stroke adds to the layer and schedules a save; the tick saves; ok clears saving", () => {
  let { m, fx } = fold(plain(), [ptr("down", 10, 10, 100), ptr("move", 30, 30, 110), ptr("move", 31, 30, 115), ptr("up", 50, 50, 120)]);
  assert.equal(m.gesture, null);
  const strokes = m.paint.layers.land!;
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0]!.points, [[10, 10], [30, 30]]); // the 1px step is dropped; up adds no point
  assert.equal(strokes[0]!.size, 60);
  assert.equal(strokes[0]!.id, "s-s-0");
  assert.equal(m.paintChangedAt, 120);
  assert.deepEqual(fx.filter((e) => e.type === "later"), [{ type: "later", ms: 1500, msg: { type: "tick", t: 1620 } }]);

  // Too early: nothing.
  assert.deepEqual(update(m, { type: "tick", t: 1000 })[1], []);
  const r = fold(m, [{ type: "tick", t: 1620 }]);
  const posts = http(r.fx);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.method, "POST");
  assert.equal(posts[0]!.path, "/api/paint");
  assert.deepEqual((posts[0]!.body as { paint: unknown }).paint, m.paint);
  assert.equal(r.m.saving, true);
  assert.equal(r.m.paintChangedAt, null);
  assert.equal(r.m.pending[posts[0]!.id], "paint");

  // A second tick while saving does nothing.
  assert.deepEqual(update(r.m, { type: "tick", t: 9999 })[1], []);
  const done = fold(r.m, [{ type: "reply", id: posts[0]!.id, ok: true, data: {} }]);
  assert.equal(done.m.saving, false);
  assert.deepEqual(done.m.pending, {});
  assert.deepEqual(done.fx, []);
});

test("erase and layer/size choices shape the stroke", () => {
  const m = fold(plain(), [
    { type: "tool", tool: { mode: "paint", layer: "rivers", erase: true } },
    { type: "size", layer: "rivers", size: 9 },
    ptr("down", 5, 5, 0),
    ptr("up", 5, 5, 1),
  ]).m;
  assert.deepEqual(m.paint.layers.rivers![0], { id: "s-s-0", size: 9, points: [[5, 5]], erase: true });
});

test("a failed paint save keeps the paint dirty, toasts, and tries again", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 10), { type: "tick", t: 2000 }]);
  const id = http(a.fx)[0]!.id;
  const b = fold(a.m, [{ type: "reply", id, ok: false, data: { error: "disk full" } }]);
  assert.equal(b.m.saving, false);
  assert.notEqual(b.m.paintChangedAt, null);
  assert.equal(b.m.toast, "paint not saved (disk full); trying again");
  const retry = b.fx.find((e): e is Extract<Effect, { type: "later" }> => e.type === "later" && e.msg.type === "tick")!;
  assert.ok(retry !== undefined);
  // The retry's tick saves again.
  assert.equal(http(fold(b.m, [retry.msg]).fx).length, 1);
});

test("a failed message goes back in the composer", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "a tower" }, { type: "send" }]);
  const id = http(a.fx)[0]!.id;
  assert.equal(composerParts(a.m.composer).length === 0 || (composerParts(a.m.composer)[0] as { text: string }).text === "", true);
  const b = fold(a.m, [{ type: "reply", id, ok: false, data: { error: "connection refused" } }]);
  assert.deepEqual(composerParts(b.m.composer), [{ text: "a tower" }]);
  assert.match(b.m.toast ?? "", /back in the box/);
});

test("undo and redo", () => {
  const stroke = [ptr("down", 1, 1, 0), ptr("move", 20, 20, 1), ptr("up", 20, 20, 2)];
  const a = fold(plain(), [...stroke, ...stroke.map((p) => ({ ...p, t: 100 }) as Msg)]);
  assert.equal(a.m.paint.layers.land!.length, 2);
  assert.equal(a.m.undo.length, 2);
  const u = fold(a.m, [{ type: "undo" }]);
  assert.equal(u.m.paint.layers.land!.length, 1);
  assert.equal(u.m.redo.length, 1);
  assert.ok(u.fx.some((e) => e.type === "later"));
  const u2 = fold(u.m, [{ type: "undo" }]);
  assert.deepEqual(u2.m.paint, { layers: {}, labels: [] });
  assert.deepEqual(fold(u2.m, [{ type: "undo" }]).fx, []); // nothing left to undo
  const r = fold(u2.m, [{ type: "redo" }, { type: "redo" }]);
  assert.deepEqual(r.m.paint, a.m.paint);
  assert.equal(r.m.redo.length, 0);
  assert.deepEqual(fold(r.m, [{ type: "redo" }]).fx, []);
  // A new stroke after undo clears redo.
  const v = fold(u.m, stroke);
  assert.equal(v.m.redo.length, 0);
});

test("Cmd-Z and Cmd-Shift-Z are undo and redo", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), { type: "key", key: "z", meta: true, shift: false }]);
  assert.deepEqual(a.m.paint.layers, {});
  const b = fold(a.m, [{ type: "key", key: "Z", meta: true, shift: true }]);
  assert.equal(b.m.paint.layers.land!.length, 1);
});

const markTool = (shape: "point" | "path" | "area" | "arrow"): Msg => ({ type: "tool", tool: { mode: "mark", shape } });

test("a click with a mark tool adds a point mark and a mark segment", () => {
  const a = fold(plain(), [markTool("path"), ptr("down", 100, 120, 5), ptr("up", 101, 121, 6)]);
  const c = a.m.composer;
  assert.deepEqual(c.marks, [{ id: "k-s-0", shape: { kind: "point", at: [100, 120] } }]);
  assert.deepEqual(c.segments, [{ text: "" }, { mark: "k-s-0" }, { text: " " }]);
  assert.deepEqual(a.fx, [{ type: "focusComposer" }]);
  assert.deepEqual(a.m.paint, { layers: {}, labels: [] });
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
    parts: [{ text: "castle " }, { mark: "k-s-0" }, { text: " and a road" }],
    marks: [{ id: "k-s-0", shape: { kind: "point", at: [7, 8] } }],
  });
  assert.deepEqual(a.m.composer.segments, [{ text: "" }]);
  assert.deepEqual(a.m.composer.marks, []);
  assert.equal(a.m.pending[posts[0]!.id], "message");
  // The reply focuses the new thread and keeps replying in it.
  const b = fold(a.m, [{ type: "reply", id: posts[0]!.id, ok: true, data: { thread: "t-1" } }]);
  assert.equal(b.m.focus, "t-1");
  // The composer stays on "new thread": the next message is not taken as a reply.
  assert.equal(b.m.composer.thread, null);
});

test("send in a thread carries the thread id; an empty composer sends nothing", () => {
  const a = fold(plain(), [{ type: "send" }]);
  assert.deepEqual(a.fx, []);
  const b = fold(plain(), [{ type: "composeText", index: 0, text: "  " }, { type: "send" }]);
  assert.deepEqual(b.fx, []);
  const c = fold(plain(), [{ type: "composeThread", thread: "t-9" }, { type: "composeText", index: 0, text: "hi" }, { type: "send" }]);
  assert.deepEqual(http(c.fx)[0]!.body, { thread: "t-9", parts: [{ text: "hi" }], marks: [] });
  assert.equal(c.m.composer.thread, "t-9");
});

test("a mark alone is enough to send; removing a mark drops it and merges text", () => {
  const a = fold(plain(), [{ type: "composeText", index: 0, text: "a" }, markTool("point"), ptr("down", 1, 1, 0), ptr("up", 1, 1, 0), { type: "composeText", index: 2, text: "b" }]);
  const b = fold(a.m, [{ type: "composeRemoveMark", mark: "k-s-0" }]);
  assert.deepEqual(b.m.composer.segments, [{ text: "ab" }]);
  assert.deepEqual(b.m.composer.marks, []);
});

test("send with unsaved paint saves it first", () => {
  const a = fold(plain(), [ptr("down", 1, 1, 0), ptr("up", 1, 1, 1), { type: "composeText", index: 0, text: "like this" }, { type: "send" }]);
  const posts = http(a.fx);
  assert.deepEqual(posts.map((p) => p.path), ["/api/paint", "/api/message"]);
  assert.equal(a.m.saving, true);
  assert.equal(a.m.paintChangedAt, null);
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
    assert.equal(b.m.composer.marks.length, 1);
    assert.deepEqual(b.m.paint, a.m.paint);
  }
  const p = fold(plain(), [{ type: "voiceStart", t: 1000 }]);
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

test("voice: a stroke painted while talking is painted, and is a mark spanning the words said as it was drawn", () => {
  // Talking starts at 1000; the stroke runs 1850..2850, so over "wider down to the" (900..1800 after the start).
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1850), ptr("move", 40, 10, 2400), ptr("up", 80, 10, 2850)]);
  const stroke = a.m.paint.layers["land"]![0]!;
  assert.deepEqual(stroke.points, [[10, 10], [40, 10]]);
  assert.deepEqual(a.m.composer.marks, [{ id: "k-s-1", shape: { kind: "paint", layer: "land", size: stroke.size, points: stroke.points, stroke: stroke.id }, t: 850, end: 1850 }]);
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
  const a = fold(plain(), [{ type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1100), ptr("move", 60, 10, 1200), ptr("up", 90, 10, 1300), { type: "undo" }]);
  assert.deepEqual(a.m.composer.marks, []);
  const b = fold(plain(), [{ type: "voiceStart", t: 1000 }, ptr("down", 10, 10, 1400), ptr("move", 60, 10, 1600), ptr("up", 90, 10, 2300)]);
  const { m } = transcribedWith(b.m, said);
  const id = m.composer.marks[0]!.id;
  assert.ok(m.composer.segments.some((s) => "end" in s));
  const c = fold(m, [{ type: "composeRemoveMark", mark: id }]);
  assert.ok(!c.m.composer.segments.some((s) => "end" in s || "mark" in s));
});

test("labels: a click elsewhere keeps the open label's text; emptying a label removes it", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, ptr("down", 100, 100, 0), { type: "labelText", text: "Varrow" }, ptr("down", 400, 400, 10)]);
  assert.deepEqual(a.m.paint.labels.map((l) => l.text), ["Varrow"]);
  // The old input's blur names its own draft, so the new draft stays open.
  const b = fold(a.m, [{ type: "labelCommit", at: [100, 100] }]);
  assert.notEqual(b.m.labelDraft, null);
  const id = b.m.paint.labels[0]!.id;
  const c = fold(b.m, [{ type: "labelCancel" }, { type: "labelEdit", id }, { type: "labelText", text: "" }, { type: "labelCommit" }]);
  assert.deepEqual(c.m.paint.labels, []);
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

test("labels: the label tool makes a draft; text and commit add a label to the paint", () => {
  const a = fold(plain(), [{ type: "tool", tool: { mode: "label" } }, ptr("down", 300, 200, 0)]);
  assert.deepEqual(a.m.labelDraft, { at: [300, 200], text: "", id: null });
  const b = fold(a.m, [{ type: "labelText", text: "  Port Vell " }, { type: "labelCommit" }]);
  assert.equal(b.m.labelDraft, null);
  assert.deepEqual(b.m.paint.labels, [{ id: "l-s-0", text: "Port Vell", at: [300, 200] }]);
  assert.ok(b.fx.some((e) => e.type === "later"));
  assert.notEqual(b.m.paintChangedAt, null);
  // Clicking the label again edits it; commit replaces in place.
  const c = fold(b.m, [ptr("down", 302, 201, 5)]);
  assert.deepEqual(c.m.labelDraft, { at: [300, 200], text: "Port Vell", id: "l-s-0" });
  const d = fold(c.m, [{ type: "labelText", text: "Port Nell" }, { type: "labelCommit" }]);
  assert.deepEqual(d.m.paint.labels.map((l) => l.text), ["Port Nell"]);
  // Empty text commits nothing; delete removes.
  const e = fold(a.m, [{ type: "labelCommit" }]);
  assert.deepEqual(e.m.paint.labels, []);
  assert.equal(e.m.labelDraft, null);
  const f = fold(b.m, [{ type: "labelDelete", id: "l-s-0" }]);
  assert.deepEqual(f.m.paint.labels, []);
});

test("a hello of a different build after one was seen reloads; the same build does not", () => {
  const a = fold(plain(), [hello("b2")]);
  assert.deepEqual(a.fx, [{ type: "reload" }]);
  assert.equal(a.m.build, "b1");
  assert.deepEqual(fold(plain(), [hello("b1")]).fx, []);
  assert.deepEqual(fold(plain(), [{ type: "server", event: { type: "reload", build: "b3" } }]).fx, [{ type: "reload" }]);
});

test("hello keeps unsaved local paint across a reload and saves it", () => {
  const a = fold(initModel({ session: "s" }), [hello()]).m;
  const dirty = { ...a, paint: { layers: { land: [{ id: "x", size: 1, points: [[1, 1]] as [number, number][] }] }, labels: [] }, paintChangedAt: 5 };
  const b = fold(dirty, [hello()]);
  assert.equal(b.m.paint, dirty.paint);
  assert.equal(http(b.fx)[0]!.path, "/api/paint");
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
    { type: "tick", t: 5000 },
  ];
  const a = fold(initModel({ session: "s" }), msgs);
  const b = fold(initModel({ session: "s" }), msgs);
  assert.deepEqual(a.m, b.m);
  assert.deepEqual(a.fx, b.fx);
  assert.equal(a.m.seq > 0, true);
});

test("a pan drag moves the view by the pointer's screen travel, at any scale", () => {
  const start = { ...ready(), tool: { mode: "pan" as const } };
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
const key = (k: string): Msg => ({ type: "key", key: k, meta: false, shift: false });
const atReply = (fx: Effect[], sketch: unknown = { version: "old0old0old0" }) => {
  const req = http(fx).find((e) => e.path.startsWith("/api/at/"))!;
  return { type: "reply", id: req.id, ok: true, data: { paint: { layers: {}, labels: [] }, entries: [], sketch } } satisfies Msg;
};

test("history: ← from now steps to the newest commit and asks for it; ← and → step; → at the newest stays in history", () => {
  const a = fold(withHistory(), [key("ArrowLeft")]);
  assert.equal(a.m.past!.sha, "c3");
  assert.deepEqual(http(a.fx).map((e) => e.path), ["/api/at/c3"]);
  const b = fold(a.m, [atReply(a.fx), key("ArrowLeft"), key("ArrowLeft"), key("ArrowLeft")]);
  assert.equal(b.m.past!.sha, "c1"); // the oldest stops there
  // The drawing from before stays shown while the next commit's loads.
  assert.deepEqual(b.m.past!.sketch, { version: "old0old0old0" });
  const c = fold(b.m, [key("ArrowRight"), key("ArrowRight"), key("ArrowRight")]);
  assert.equal(c.m.past!.sha, "c3");
  assert.notEqual(c.m.past, null); // back to now is its own act
  assert.equal(fold(c.m, [key("Escape")]).m.past, null);
  assert.equal(fold(c.m, [{ type: "historyAt", sha: null }]).m.past, null);
});

test("history: the scrub controls fade after the last step, and a move or a key brings them back", () => {
  const a = fold(withHistory(), [{ type: "historyStep", delta: 1 }]);
  const fades = a.fx.filter((e): e is Extract<Effect, { type: "later" }> => e.type === "later");
  assert.deepEqual(fades.map((e) => e.ms), [HISTORY_FADE_MS]);
  const b = fold(a.m, [{ type: "historyStep", delta: 1 }]);
  // The first pause's timer is stale now: only the latest fades them.
  assert.equal(fold(b.m, [fades[0]!.msg]).m.past!.awake, true);
  const latest = b.fx.filter((e): e is Extract<Effect, { type: "later" }> => e.type === "later").at(-1)!;
  const faded = fold(b.m, [latest.msg]).m;
  assert.equal(faded.past!.awake, false);
  assert.equal(fold(faded, [ptr("move", 5, 5, 0)]).m.past!.awake, true);
  assert.equal(fold(faded, [key("Shift")]).m.past!.awake, true);
});

test("history: a late answer for a commit stepped past is dropped; the canvas does not paint or mark", () => {
  const a = fold(withHistory(), [{ type: "historyStep", delta: 1 }]);
  const b = fold(a.m, [{ type: "historyStep", delta: 1 }, atReply(a.fx, { version: "c3c3c3c3c3c3" })]);
  assert.equal(b.m.past!.sha, "c2");
  assert.equal(b.m.past!.sketch, undefined);
  const c = fold(b.m, [ptr("down", 10, 10, 0), ptr("move", 50, 50, 10), ptr("up", 50, 50, 20)]);
  assert.deepEqual(c.m.paint, b.m.paint);
  assert.deepEqual(c.m.composer.marks, []);
});
