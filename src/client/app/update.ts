// update: fold one Msg into the Model, returning the effects to run. Pure and
// synchronous: no DOM, no clock, no randomness (time comes in on messages; ids
// come from the session and a counter), so a page's log replays to the same
// state in Node and in a browser.
import type { Mark, Shape, Vec2 } from "../../shared/journal.js";
import { CHAT_THREAD } from "../../shared/journal.js";
import { KINDS } from "../../shared/kinds.js";
import type { SketchState, TranscribeResult, WorkSnapshot } from "../../shared/protocol.js";
import type { Paint, Stroke } from "../../shared/work.js";
import { interleave, spreadWords } from "../../shared/voice.js";
import type { Composer, Effect, MarkShape, Model, Msg, Recording, Segment } from "./model.js";
import { EMPTY_COMPOSER, composerParts } from "./model.js";

/** Paint saves this long after the last stroke, so a burst of strokes is one commit. */
export const SAVE_AFTER_MS = 1500;
/** A press that moves less than this (screen px at scale 1) is a point, not a path. */
const CLICK_SLOP = 5;
const MIN_STEP = 2;

type Result = [Model, Effect[]];

/** The view that shows the whole sheet centered in the stage, with a margin. */
export function fitView(m: Model): Model["view"] {
  if (m.stage === null || m.work === null) return m.view;
  const { width, height } = m.work.info;
  const scale = Math.min((m.stage.width - 40) / width, (m.stage.height - 40) / height, 2);
  return { scale, x: (m.stage.width - width * scale) / 2, y: (m.stage.height - height * scale) / 2 };
}

function refit(m: Model): Model {
  return m.fitted ? { ...m, view: fitView(m) } : m;
}

function fresh(m: Model, prefix: string): [string, Model] {
  return [`${prefix}-${m.session}-${m.seq}`, { ...m, seq: m.seq + 1 }];
}

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

const round = (p: Vec2): Vec2 => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];

function withWork(m: Model, f: (w: WorkSnapshot) => WorkSnapshot): Model {
  return m.work === null ? m : { ...m, work: f(m.work) };
}

function setPaint(m: Model, paint: Paint, t: number): Result {
  const next: Model = { ...m, paint, undo: [...m.undo.slice(-99), m.paint], redo: [], paintChangedAt: t };
  return [next, [{ type: "later", ms: SAVE_AFTER_MS, msg: { type: "tick", t: t + SAVE_AFTER_MS } }]];
}

function savePaint(m: Model): Result {
  if (m.paintChangedAt === null || m.saving) return [m, []];
  const [id, m2] = fresh(m, "req");
  return [
    { ...m2, saving: true, paintChangedAt: null, pending: { ...m2.pending, [id]: "paint" } },
    [{ type: "http", id, method: "POST", path: "/api/paint", body: { paint: m.paint } }],
  ];
}

/** Add a mark to the composer; `t` and `end` are page-clock times of the gesture, kept relative to the recording while talking. */
function addMark(m: Model, shape: Shape, t: number, end?: number): Result {
  const [id, m2] = fresh(m, "k");
  const c = m2.composer;
  const r = c.recording;
  const mark: Mark = { id, shape, ...(r !== null ? { t: Math.max(0, t - r.startedAt), ...(end === undefined ? {} : { end: Math.max(0, end - r.startedAt) }) } : {}) };
  if (c.recording !== null) return [{ ...m2, composer: { ...c, marks: [...c.marks, mark] } }, []];
  // Typed: the mark goes where the caret is (at the end when there is none), and the caret follows it.
  const at = c.caret !== null && c.caret.index < c.segments.length ? c.caret : null;
  const seg = at === null ? undefined : c.segments[at.index];
  if (at === null || seg === undefined || !("text" in seg)) {
    const segments: Segment[] = [...c.segments, { mark: id }, { text: " " }];
    return [{ ...m2, composer: { ...c, marks: [...c.marks, mark], segments, caret: { index: segments.length - 1, offset: 1 }, gen: c.gen + 1 } }, [{ type: "focusComposer" }]];
  }
  const before = seg.text.slice(0, at.offset);
  const after = seg.text.slice(at.offset);
  const rest = after.startsWith(" ") ? after : ` ${after}`;
  const segments: Segment[] = [...c.segments.slice(0, at.index), { text: before }, { mark: id }, { text: rest }, ...c.segments.slice(at.index + 1)];
  return [{ ...m2, composer: { ...c, marks: [...c.marks, mark], segments, caret: { index: at.index + 2, offset: 1 }, gen: c.gen + 1 } }, [{ type: "focusComposer" }]];
}

function shapeOf(kind: MarkShape, points: Vec2[], slop: number): Shape {
  const first = points[0]!;
  const last = points.at(-1)!;
  const moved = points.some((p) => dist(p, first) > slop);
  if (kind === "point" || !moved) return { kind: "point", at: round(first) };
  if (kind === "arrow") return { kind: "arrow", from: round(first), to: round(last) };
  return { kind, points: points.map(round) };
}

function labelAt(m: Model, p: Vec2): string | null {
  const hit = m.paint.labels.find((l) => dist(l.at, p) < 24 / m.view.scale);
  return hit?.id ?? null;
}

export function update(m: Model, msg: Msg): Result {
  switch (msg.type) {
    case "server": {
      const e = msg.event;
      switch (e.type) {
        case "hello": {
          if (m.build !== null && e.build !== m.build) return [m, [{ type: "reload" }]];
          const kind = KINDS[e.work.info.kind] ?? null;
          // Unsaved paint kept across a reload wins, if it was painted on this work; otherwise take the server's.
          const sameWork = m.workId === e.work.id;
          const keepLocal = m.paintChangedAt !== null && sameWork;
          const tool = m.tool.mode === "paint" && kind !== null && !kind.layers.some((l) => l.id === (m.tool as { layer: string }).layer) ? { mode: "paint" as const, layer: kind.layers[0]!.id, erase: false } : m.tool;
          const fresh = sameWork ? m : { ...m, composer: EMPTY_COMPOSER, focus: null, panel: "threads" as const, fitted: true };
          const next: Model = refit({ ...fresh, workId: e.work.id, build: e.build, work: e.work, kind, tool, savedPaint: e.work.paint, paint: keepLocal ? m.paint : e.work.paint, paintChangedAt: keepLocal ? m.paintChangedAt : null, connection: "live" });
          return keepLocal ? savePaint(next) : [next, []];
        }
        case "entries":
          // Skip entries the page already has (the hello snapshot can hold some of them).
          return [withWork(m, (w) => ({ ...w, entries: [...w.entries, ...e.entries.slice(Math.max(0, w.entries.length - e.from))] })), []];
        case "paint": {
          const local = m.paintChangedAt !== null || m.saving;
          return [withWork({ ...m, savedPaint: e.paint, paint: local ? m.paint : e.paint }, (w) => ({ ...w, paint: e.paint, history: e.history })), []];
        }
        case "history":
          return [withWork(m, (w) => ({ ...w, history: e.history })), []];
        case "sketch":
          return [withWork(m, (w) => ({ ...w, sketch: e.sketch })), []];
        case "agent":
          return [withWork(m, (w) => ({ ...w, agent: e.agent })), []];
        case "reload":
          return e.build !== m.build ? [m, [{ type: "reload" }]] : [m, []];
        case "dev-request":
          return [m, [{ type: "devAnswer", id: e.id, what: e.what }]];
      }
      return [m, []];
    }
    case "connection":
      return [{ ...m, connection: msg.state }, []];

    case "pointer": {
      const p: Vec2 = [(msg.x - m.view.x) / m.view.scale, (msg.y - m.view.y) / m.view.scale];
      const screen: Vec2 = [msg.x, msg.y];
      if (msg.phase === "leave") return [{ ...m, hover: null }, []];
      // In history the canvas is for looking: a move brings the scrub controls back.
      if (m.past !== null) return msg.phase === "move" && !m.past.awake ? wakePast(m) : [m, []];
      if (msg.phase === "down") {
        if (m.past !== null) return [m, []];
        const pan = m.tool.mode === "pan" || msg.button === 1;
        if (pan) return [{ ...m, gesture: { kind: "pan", from: screen, view: m.view } }, []];
        switch (m.tool.mode) {
          case "paint": {
            const [id, m2] = fresh(m, "s");
            const size = m.sizes[m.tool.layer] ?? m.kind?.layers.find((l) => l.id === (m.tool as { layer: string }).layer)?.size ?? 20;
            const stroke: Stroke = { id, size, points: [round(p)], ...(m.tool.erase ? { erase: true } : {}) };
            return [{ ...m2, gesture: { kind: "paint", stroke, layer: m.tool.layer, t: msg.t } }, []];
          }
          case "mark":
            return [{ ...m, gesture: { kind: "mark", shape: m.tool.shape, points: [p], t: msg.t } }, []];
          case "label": {
            // A click elsewhere first keeps what was typed in the open label.
            if (m.labelDraft !== null) {
              const [kept, fx] = update(m, { type: "labelCommit" });
              const [next, fx2] = update(kept, msg);
              return [next, [...fx, ...fx2]];
            }
            const hit = labelAt(m, p);
            const label = hit === null ? null : m.paint.labels.find((l) => l.id === hit)!;
            return [{ ...m, labelDraft: label === null ? { at: round(p), text: "", id: null } : { at: label.at, text: label.text, id: label.id } }, []];
          }
        }
        return [m, []];
      }
      const g = m.gesture;
      if (msg.phase === "move") {
        if (g === null) return [{ ...m, hover: p }, []];
        switch (g.kind) {
          case "pan":
            return [{ ...m, fitted: false, view: { ...g.view, x: g.view.x + screen[0] - g.from[0], y: g.view.y + screen[1] - g.from[1] } }, []];
          case "paint": {
            const last = g.stroke.points.at(-1)!;
            if (dist(last, p) < MIN_STEP) return [{ ...m, hover: p }, []];
            return [{ ...m, hover: p, gesture: { ...g, stroke: { ...g.stroke, points: [...g.stroke.points, round(p)] } } }, []];
          }
          case "mark": {
            if (g.shape === "arrow") return [{ ...m, hover: p, gesture: { ...g, points: [g.points[0]!, p] } }, []];
            if (dist(g.points.at(-1)!, p) < MIN_STEP) return [{ ...m, hover: p }, []];
            return [{ ...m, hover: p, gesture: { ...g, points: [...g.points, p] } }, []];
          }
        }
      }
      // up
      if (g === null) return [m, []];
      const done = { ...m, gesture: null };
      switch (g.kind) {
        case "pan":
          return [done, []];
        case "paint": {
          const layers = { ...done.paint.layers, [g.layer]: [...(done.paint.layers[g.layer] ?? []), g.stroke] };
          const [painted, fx] = setPaint(done, { ...done.paint, layers }, msg.t);
          if (painted.composer.recording?.state !== "recording") return [painted, fx];
          // Painting while talking: the stroke is in the paint, and in the message as a mark spanning the words said while it was drawn.
          const s = g.stroke;
          const shape: Shape = { kind: "paint", layer: g.layer, size: s.size, points: s.points, stroke: s.id, ...(s.erase === true ? { erase: true } : {}) };
          const [marked, fx2] = addMark(painted, shape, g.t, msg.t);
          return [marked, [...fx, ...fx2]];
        }
        case "mark":
          return addMark(done, shapeOf(g.shape, g.shape === "arrow" ? [g.points[0]!, ...g.points.slice(1), p] : [...g.points, p], CLICK_SLOP / m.view.scale), g.t, msg.t);
      }
      return [done, []];
    }

    case "wheel": {
      if (msg.zoom) {
        const scale = Math.min(8, Math.max(0.2, m.view.scale * Math.exp(-msg.dy * 0.01)));
        // Keep the work point under the cursor fixed: screen = work * scale + offset.
        const wx = (msg.x - m.view.x) / m.view.scale;
        const wy = (msg.y - m.view.y) / m.view.scale;
        return [{ ...m, fitted: false, view: { scale, x: msg.x - wx * scale, y: msg.y - wy * scale } }, []];
      }
      return [{ ...m, fitted: false, view: { ...m.view, x: m.view.x - msg.dx, y: m.view.y - msg.dy } }, []];
    }

    case "tick":
      if (m.paintChangedAt !== null && msg.t - m.paintChangedAt >= SAVE_AFTER_MS) return savePaint(m);
      return [m, []];

    case "tool":
      return [{ ...m, tool: msg.tool, labelDraft: null }, []];
    case "size":
      return [{ ...m, sizes: { ...m.sizes, [msg.layer]: msg.size } }, []];
    case "undo": {
      const prev = m.undo.at(-1);
      if (prev === undefined) return [m, []];
      const next: Model = { ...m, paint: prev, undo: m.undo.slice(0, -1), redo: [...m.redo, m.paint], paintChangedAt: m.paintChangedAt ?? 0 };
      return savePaintSoon(dropUnpainted(next));
    }
    case "redo": {
      const nextPaint = m.redo.at(-1);
      if (nextPaint === undefined) return [m, []];
      return savePaintSoon({ ...m, paint: nextPaint, redo: m.redo.slice(0, -1), undo: [...m.undo, m.paint], paintChangedAt: m.paintChangedAt ?? 0 });
    }
    case "show":
      return [{ ...m, layersShown: { paint: msg.paint ?? m.layersShown.paint, render: msg.render ?? m.layersShown.render } }, []];
    case "viewReset":
      return [{ ...m, fitted: true, view: fitView(m) }, []];
    case "stageSize":
      return [refit({ ...m, stage: { width: msg.width, height: msg.height } }), []];

    case "composeText": {
      const segments = m.composer.segments.map((s, i) => (i === msg.index && "text" in s ? { text: msg.text } : s));
      return [{ ...m, composer: { ...m.composer, segments } }, []];
    }
    case "composeRemoveMark": {
      const segments = m.composer.segments.filter((s) => !(("mark" in s && s.mark === msg.mark) || ("end" in s && s.end === msg.mark)));
      return [{ ...m, composer: { ...m.composer, segments: mergeText(segments), marks: m.composer.marks.filter((k) => k.id !== msg.mark), gen: m.composer.gen + 1 } }, []];
    }
    case "composeThread":
      return [{ ...m, composer: { ...m.composer, thread: msg.thread }, focus: msg.thread ?? m.focus }, []];
    case "send": {
      const c = m.composer;
      if (c.recording !== null) return [m, []];
      const parts = composerParts(c);
      if (parts.every((p) => "text" in p && p.text.trim() === "")) return [m, []];
      // Save paint first, so the message's commit holds the paint it talks about.
      const [m1, saveFx] = m.paintChangedAt !== null ? savePaint(m) : [m, []];
      const [id, m2] = fresh(m1, "req");
      const body = { ...(c.thread === null ? {} : { thread: c.thread }), parts, marks: c.marks, ...(c.speech === null ? {} : { speech: c.speech }) };
      return [
        { ...m2, composer: { ...EMPTY_COMPOSER, thread: c.thread, gen: c.gen + 1 }, pending: { ...m2.pending, [id]: "message" }, unsent: { ...m2.unsent, [id]: c } },
        [...saveFx, { type: "http", id, method: "POST", path: "/api/message", body }],
      ];
    }
    case "focus":
      return [{ ...m, focus: msg.thread, composer: { ...m.composer, thread: msg.thread } }, []];
    case "sketchRun":
      return [{ ...m, sketchRun: { version: msg.version, ok: msg.ok, ...(msg.error === undefined ? {} : { error: msg.error }) } }, []];
    case "composeCaret":
      return [{ ...m, composer: { ...m.composer, caret: { index: msg.index, offset: msg.offset } } }, []];
    case "panel": {
      // The chat tab writes into the chat thread; back on threads, the composer follows the focused thread.
      const thread = msg.panel === "chat" ? CHAT_THREAD : m.focus === CHAT_THREAD ? null : m.focus;
      return [{ ...m, panel: msg.panel, focus: msg.panel === "chat" ? CHAT_THREAD : thread, composer: { ...m.composer, thread } }, []];
    }
    case "accept": {
      const [id, m2] = fresh(m, "req");
      return [{ ...m2, pending: { ...m2.pending, [id]: "accept" } }, [{ type: "http", id, method: "POST", path: "/api/action", body: { thread: msg.thread, action: msg.action ?? "accept" } }]];
    }

    case "voiceStart": {
      if (m.composer.recording !== null) return [m, []];
      // While talking, painting paints (each stroke goes in the message too) and the Point-at tools point;
      // a label or pan tool becomes the point mark until talking stops.
      const pointing = m.tool.mode === "mark" || m.tool.mode === "paint";
      const recording: Recording = { startedAt: msg.t, live: { final: "", interim: "" }, state: "recording", ...(pointing ? {} : { toolBefore: m.tool }) };
      // (A paint tool keeps painting: its strokes become paint marks with spans.)
      return [{ ...m, labelDraft: null, tool: pointing ? m.tool : { mode: "mark", shape: "point" }, composer: { ...m.composer, recording } }, [{ type: "voice", action: "start" }]];
    }
    case "voiceStarted": {
      const r = m.composer.recording;
      if (r === null || r.state !== "recording") return [m, []];
      // Marks made before the audio began keep their order, at time zero.
      const shift = msg.t - r.startedAt;
      const marks = m.composer.marks.map((k) => (k.t === undefined ? k : { ...k, t: Math.max(0, k.t - shift), ...(k.end === undefined ? {} : { end: Math.max(0, k.end - shift) }) }));
      return [{ ...m, composer: { ...m.composer, marks, recording: { ...r, startedAt: msg.t } } }, []];
    }
    case "voiceLive": {
      const r = m.composer.recording;
      if (r === null || r.state !== "recording") return [m, []];
      return [{ ...m, composer: { ...m.composer, recording: { ...r, live: { final: msg.final, interim: msg.interim } } } }, []];
    }
    case "voiceStop": {
      const r = m.composer.recording;
      if (r === null || r.state !== "recording") return [m, []];
      const [id, m2] = fresh(m, "req");
      const recording = { ...r, state: "transcribing" as const, durationMs: msg.t - r.startedAt, live: { final: `${r.live.final} ${r.live.interim}`.trim(), interim: "" } };
      return [{ ...m2, tool: r.toolBefore ?? m2.tool, composer: { ...m2.composer, recording }, pending: { ...m2.pending, [id]: "transcribe" } }, [{ type: "voice", action: "stop" }, { type: "upload", id, path: "/api/audio" }]];
    }
    case "voiceCancel":
    case "voiceError": {
      // Marks made while talking belong to words that will not come: they go too (strokes stay painted).
      const r = m.composer.recording;
      const composer = { ...m.composer, recording: null, marks: r === null ? m.composer.marks : m.composer.marks.filter((k) => k.t === undefined) };
      const next = { ...m, composer, tool: r?.toolBefore ?? m.tool };
      return msg.type === "voiceCancel" ? [next, [{ type: "voice", action: "cancel" }]] : [{ ...next, toast: `voice: ${msg.message}` }, [{ type: "later", ms: 6000, msg: { type: "toast", text: null } }]];
    }

    case "labelText":
      return m.labelDraft === null ? [m, []] : [{ ...m, labelDraft: { ...m.labelDraft, text: msg.text } }, []];
    case "labelCancel":
      return [{ ...m, labelDraft: null }, []];
    case "labelCommit": {
      const d = m.labelDraft;
      if (d === null || (msg.at !== undefined && (msg.at[0] !== d.at[0] || msg.at[1] !== d.at[1]))) return [m, []];
      if (d.text.trim() === "") {
        // Emptying a label's text removes it.
        if (d.id === null) return [{ ...m, labelDraft: null }, []];
        return setPaint({ ...m, labelDraft: null }, { ...m.paint, labels: m.paint.labels.filter((l) => l.id !== d.id) }, m.paintChangedAt ?? 0);
      }
      const [id, m2] = d.id === null ? fresh(m, "l") : [d.id, m];
      const others = m2.paint.labels.filter((l) => l.id !== id);
      return setPaint({ ...m2, labelDraft: null }, { ...m2.paint, labels: [...others, { id, text: d.text.trim(), at: d.at }] }, m2.paintChangedAt ?? 0);
    }
    case "labelEdit": {
      const l = m.paint.labels.find((x) => x.id === msg.id);
      return l === undefined ? [m, []] : [{ ...m, labelDraft: { at: l.at, text: l.text, id: l.id } }, []];
    }
    case "labelDelete":
      return setPaint({ ...m, labelDraft: null }, { ...m.paint, labels: m.paint.labels.filter((l) => l.id !== msg.id) }, m.paintChangedAt ?? 0);

    case "historyAt":
      return msg.sha === null ? [{ ...m, past: null }, []] : goToPast(m, msg.sha);
    case "historyStep": {
      const list = m.work?.history ?? [];
      const at = m.past === null ? -1 : list.findIndex((c) => c.sha === m.past!.sha);
      const next = list[Math.min(list.length - 1, Math.max(0, at + msg.delta))];
      if (next === undefined || (m.past !== null && next.sha === m.past.sha)) return m.past === null ? [m, []] : wakePast(m);
      return goToPast(m, next.sha);
    }
    case "historyIdle":
      return m.past === null || m.past.wake !== msg.wake ? [m, []] : [{ ...m, past: { ...m.past, awake: false } }, []];

    case "key": {
      if (msg.key === "Escape") {
        if (m.labelDraft !== null) return [{ ...m, labelDraft: null }, []];
        if (m.gesture !== null) return [{ ...m, gesture: null }, []];
        if (m.past !== null) return [{ ...m, past: null }, []];
        return [m, []];
      }
      if (msg.key === "ArrowLeft") return update(m, { type: "historyStep", delta: 1 });
      if (msg.key === "ArrowRight" && m.past !== null) return update(m, { type: "historyStep", delta: -1 });
      if (m.past !== null) return wakePast(m);
      if (msg.meta && msg.key.toLowerCase() === "z") return update(m, { type: msg.shift ? "redo" : "undo" });
      return [m, []];
    }

    case "reply": {
      const kind = m.pending[msg.id];
      const pending = { ...m.pending };
      delete pending[msg.id];
      const unsent = { ...m.unsent };
      const sent = unsent[msg.id];
      delete unsent[msg.id];
      const base = { ...m, pending, unsent };
      if (!msg.ok) {
        const text = typeof msg.data === "object" && msg.data !== null && "error" in msg.data ? String((msg.data as { error: unknown }).error) : "request failed";
        const clear: Effect = { type: "later", ms: 6000, msg: { type: "toast", text: null } };
        if (kind === "paint") {
          // Try again shortly: the server may be restarting.
          const failed = { ...base, saving: false, paintChangedAt: base.paintChangedAt ?? 0 };
          return [{ ...failed, toast: `paint not saved (${text}); trying again` }, [clear, { type: "later", ms: 3000, msg: { type: "tick", t: failed.paintChangedAt + SAVE_AFTER_MS } }]];
        }
        if (kind === "message" && sent !== undefined) {
          // The message goes back in the box, unless the person has started another.
          const empty = composerParts(base.composer).every((p) => "text" in p && p.text.trim() === "");
          const back = empty ? { ...base, composer: { ...sent, gen: base.composer.gen + 1 } } : base;
          return [{ ...back, toast: `message not sent (${text})${empty ? "; it is back in the box" : ""}` }, [clear]];
        }
        const failed = kind === "transcribe" ? withLiveText(base) : base;
        return [{ ...failed, toast: `${kind ?? "request"}: ${text}` }, [clear]];
      }
      switch (kind) {
        case "paint":
          return [{ ...base, saving: false }, base.paintChangedAt !== null ? [{ type: "later", ms: SAVE_AFTER_MS, msg: { type: "tick", t: base.paintChangedAt + SAVE_AFTER_MS } }] : []];
        case "message": {
          // Show the thread; the composer stays where it was (a new thread's next message is new too).
          const thread = (msg.data as { thread: string }).thread;
          return [{ ...base, focus: base.panel === "chat" ? base.focus : thread }, []];
        }
        case "transcribe":
          return [transcribed(base, msg.data as TranscribeResult), [{ type: "focusComposer" }]];
        case "at": {
          const d = msg.data as { sha?: string; paint: Paint | null; entries: WorkSnapshot["entries"]; sketch: SketchState | null };
          // A late answer for a commit stepped past is dropped.
          if (base.past === null || base.past.sha !== base.pastRequests[msg.id]) return [{ ...base, pastRequests: dropKey(base.pastRequests, msg.id) }, []];
          return [{ ...base, pastRequests: dropKey(base.pastRequests, msg.id), past: { ...base.past, paint: d.paint, entries: d.entries, sketch: d.sketch } }, []];
        }
        default:
          return [base, []];
      }
    }
    case "toast":
      return [{ ...m, toast: msg.text }, msg.text === null ? [] : [{ type: "later", ms: 5000, msg: { type: "toast", text: null } }]];
  }
}

/** How long the scrub controls stay after the last step, move or key. */
export const HISTORY_FADE_MS = 2500;

function wakePast(m: Model): Result {
  if (m.past === null) return [m, []];
  const wake = m.past.wake + 1;
  return [{ ...m, past: { ...m.past, awake: true, wake } }, [{ type: "later", ms: HISTORY_FADE_MS, msg: { type: "historyIdle", wake } }]];
}

/** Look at the work as of `sha`; what was shown stays until the commit's paint, conversation and drawing arrive. */
function goToPast(m: Model, sha: string): Result {
  const [id, m2] = fresh(m, "req");
  const prev = m2.past;
  const past = { sha, paint: prev?.paint ?? null, entries: prev?.entries ?? [], ...(prev?.sketch === undefined ? {} : { sketch: prev.sketch }), awake: true, wake: prev?.wake ?? 0 };
  const [woken, fx] = wakePast({ ...m2, labelDraft: null, gesture: null, pending: { ...m2.pending, [id]: "at" }, pastRequests: { ...m2.pastRequests, [id]: sha }, past });
  return [woken, [{ type: "http", id, method: "GET", path: `/api/at/${sha}` }, ...fx]];
}

function dropKey<T>(r: Record<string, T>, key: string): Record<string, T> {
  const out = { ...r };
  delete out[key];
  return out;
}

function savePaintSoon(m: Model): Result {
  return [m, [{ type: "later", ms: SAVE_AFTER_MS, msg: { type: "tick", t: (m.paintChangedAt ?? 0) + SAVE_AFTER_MS } }]];
}

/** While talking, a stroke that undo took away leaves the message too. */
function dropUnpainted(m: Model): Model {
  const c = m.composer;
  if (c.recording === null) return m;
  const painted = new Set(Object.values(m.paint.layers).flatMap((ss) => ss.map((s) => s.id)));
  const marks = c.marks.filter((k) => k.t === undefined || k.shape.kind !== "paint" || k.shape.stroke === undefined || painted.has(k.shape.stroke));
  return marks.length === c.marks.length ? m : { ...m, composer: { ...c, marks } };
}

function mergeText(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    const prev = out.at(-1);
    if ("text" in s && prev !== undefined && "text" in prev) out[out.length - 1] = { text: `${prev.text}${s.text}` };
    else out.push(s);
  }
  return out.length === 0 || !("text" in out.at(-1)!) ? [...out, { text: "" }] : out;
}

/** The composer after a recording: the words and the marks made while talking, interleaved by time. */
function voiceComposer(c: Composer, words: ReturnType<typeof spreadWords>, speech: Composer["speech"]): Composer {
  const voiceMarks = c.marks.filter((k) => k.t !== undefined);
  const spoken = interleave(words, voiceMarks).map((p): Segment => ("text" in p ? { text: p.text } : "end" in p ? { end: p.end } : { mark: (p as { mark: string }).mark }));
  // Text typed before the recording stays in front of what was said.
  const before = c.segments.filter((s) => !("text" in s) || s.text.trim() !== "");
  const lead: Segment[] = before.length > 0 ? [...before, { text: " " }] : [];
  // Marks from the recording lose their time once placed, so a later recording times only its own.
  const marks = c.marks.map((k) => (k.t === undefined && k.end === undefined ? k : { id: k.id, shape: k.shape }));
  return { ...c, recording: null, segments: mergeText([...lead, ...spoken, { text: " " }]), marks, speech, gen: c.gen + 1 };
}

function transcribed(m: Model, r: TranscribeResult): Model {
  const rec = m.composer.recording;
  if (rec === null) return m;
  if (r.words.length === 0) return withLiveText(m, r.audio);
  return { ...m, composer: voiceComposer(m.composer, r.words, { live: rec.live.final, stt: r.stt, audio: r.audio }) };
}

function withLiveText(m: Model, audio?: string): Model {
  const rec = m.composer.recording;
  if (rec === null) return m;
  const duration = rec.durationMs ?? 0;
  return { ...m, composer: voiceComposer(m.composer, spreadWords(rec.live.final, duration), { live: rec.live.final, stt: "live", ...(audio === undefined ? {} : { audio }) }) };
}
