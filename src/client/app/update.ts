// update: fold one Msg into the Model, returning the effects to run. Pure and
// synchronous: no DOM, no clock, no randomness (time comes in on messages; ids
// come from the session and a counter), so a page's log replays to the same
// state in Node and in a browser.
import type { Mark, MessageEntry, SeenView, Shape, Vec2 } from "../../shared/journal.js";
import { resolveState } from "../../shared/state-link.js";
import type { StateContext } from "../../shared/state-link.js";
import { CHAT_THREAD, shapeCenter, viewFromParam } from "../../shared/journal.js";
import { KINDS } from "../../shared/kinds.js";
import type { FigureState, TranscribeResult, WorkSnapshot } from "../../shared/protocol.js";
import type { Stroke } from "../../shared/work.js";
import { interleave, spreadWords } from "../../shared/voice.js";
import type { Composer, Effect, MarkShape, Model, Msg, Playing, Recording, Segment, Start } from "./model.js";
import { EMPTY_COMPOSER, composerParts } from "./model.js";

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
  return m.fitted ? { ...m, view: fitView(m) } : { ...m, view: clampView(m, m.view) };
}

const VIEW_MARGIN = 20;

/** What the stage shows, as a view of the work (`SeenView`): null until the stage has a size. */
export function seenView(m: Pick<Model, "stage" | "view">): SeenView | null {
  if (m.stage === null) return null;
  const { x, y, scale } = m.view;
  // (+ 0 turns -0 into 0.)
  return { x: -x / scale + 0, y: -y / scale + 0, scale, width: m.stage.width, height: m.stage.height };
}

/**
 * A view the picture cannot leave: no smaller than fits the stage, and on each
 * axis either centered (when it fits) or with no more than a margin past its edges.
 */
export function clampView(m: Model, v: Model["view"]): Model["view"] {
  if (m.stage === null || m.work === null) return v;
  const { width, height } = m.work.info;
  const fit = fitView(m).scale;
  const scale = Math.min(8, Math.max(fit, v.scale));
  const axis = (at: number, size: number, room: number): number => {
    const shown = size * scale;
    if (shown + 2 * VIEW_MARGIN <= room) return (room - shown) / 2;
    return Math.min(VIEW_MARGIN, Math.max(room - shown - VIEW_MARGIN, at));
  };
  return { scale, x: axis(v.x, width, m.stage.width), y: axis(v.y, height, m.stage.height) };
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

/** Add a mark to the composer; `t` and `end` are page-clock times of the gesture, kept relative to the recording while talking. */
function addMark(m: Model, shape: Shape, t: number, end?: number, playing?: Playing): Result {
  const [model, fx] = addMarkTo(m, shape, t, end, playing);
  return [changed(m, model), fx];
}

/** A change to the message being written: the message before it goes on the undo stack, and redo is gone. */
function changed(before: Model, after: Model, typing = false): Model {
  if (after.composer === before.composer) return after;
  const join = typing && before.typing;
  return { ...after, undo: join ? before.undo : [...before.undo, before.composer].slice(-200), redo: [], typing };
}

/** The same words and marks (the caret may have moved): redo is still in reach. */
export function sameMessage(a: Composer, b: Composer): boolean {
  return a.segments === b.segments && a.marks === b.marks;
}

function addMarkTo(m: Model, shape: Shape, t: number, end?: number, playing?: Playing): Result {
  const [id, m2] = fresh(m, "k");
  const c = m2.composer;
  const r = c.recording;
  // A point is a moment (when it was let go), not a span; strokes, paths and arrows last from press to release.
  const moment = shape.kind === "point" && end !== undefined ? end : t;
  const until = shape.kind === "point" ? undefined : end;
  // The tick and params it was at when the gesture began.
  const at = playing === undefined ? {} : { tick: playing.tick, params: playing.params };
  const mark: Mark = { id, shape, ...at, ...(r !== null ? { t: Math.max(0, moment - r.startedAt), ...(until === undefined ? {} : { end: Math.max(0, until - r.startedAt) }) } : {}) };
  if (c.recording !== null) return [{ ...m2, composer: { ...c, marks: [...c.marks, mark] } }, []];
  // Typed: the mark goes where the caret is (at the end when there is none), and the caret follows it.
  const caret = c.caret !== null && c.caret.index < c.segments.length ? c.caret : null;
  const seg = caret === null ? undefined : c.segments[caret.index];
  if (caret === null || seg === undefined || !("text" in seg)) {
    const segments: Segment[] = [...c.segments, { mark: id }, { text: " " }];
    return [{ ...m2, composer: { ...c, marks: [...c.marks, mark], segments, caret: { index: segments.length - 1, offset: 1 }, gen: c.gen + 1 } }, [{ type: "focusComposer" }]];
  }
  const before = seg.text.slice(0, caret.offset);
  const after = seg.text.slice(caret.offset);
  const rest = after.startsWith(" ") ? after : ` ${after}`;
  const segments: Segment[] = [...c.segments.slice(0, caret.index), { text: before }, { mark: id }, { text: rest }, ...c.segments.slice(caret.index + 1)];
  return [{ ...m2, composer: { ...c, marks: [...c.marks, mark], segments, caret: { index: caret.index + 2, offset: 1 }, gen: c.gen + 1 } }, [{ type: "focusComposer" }]];
}

function shapeOf(kind: MarkShape, points: Vec2[], slop: number): Shape {
  const first = points[0]!;
  const last = points.at(-1)!;
  const moved = points.some((p) => dist(p, first) > slop);
  if (kind === "point" || !moved) return { kind: "point", at: round(first) };
  if (kind === "arrow") return { kind: "arrow", from: round(first), to: round(last) };
  return { kind, points: points.map(round) };
}

export function update(m: Model, msg: Msg): Result {
  switch (msg.type) {
    case "server": {
      const e = msg.event;
      switch (e.type) {
        case "hello": {
          if (m.build !== null && e.build !== m.build) return [m, [{ type: "reload" }]];
          const kind = KINDS[e.work.info.kind] ?? null;
          const sameWork = m.workId === e.work.id;
          const tool = m.tool.mode === "paint" && kind !== null && !kind.layers.some((l) => l.id === (m.tool as { layer: string }).layer) ? { mode: "paint" as const, layer: kind.layers[0]!.id, erase: false } : m.tool;
          // A half-written message kept across a reload stays, if it was written on this work.
          // A reconnect to another build of the figure starts afresh, as a figure push does; another work forgets everything.
          const sameBuild = sameWork && m.work?.figure.version === e.work.figure.version;
          const kept = sameBuild ? m : { ...m, start: null, pendingStart: sameWork ? m.pendingStart : null };
          const fresh = sameWork ? kept : { ...kept, figureRun: null, composer: EMPTY_COMPOSER, undo: [], redo: [], focus: CHAT_THREAD, panel: "chat" as const, fitted: true };
          return takePending(refit({ ...fresh, workId: e.work.id, build: e.build, work: e.work, kind, tool, connection: "live" }));
        }
        case "entries":
          // Skip entries the page already has (the hello snapshot can hold some of them).
          return [withWork(m, (w) => ({ ...w, entries: [...w.entries, ...e.entries.slice(Math.max(0, w.entries.length - e.from))] })), []];
        case "history":
          return [withWork(m, (w) => ({ ...w, history: e.history })), []];
        case "figure":
          // A new build starts afresh: a start belongs to the build it was asked of. One asked ahead of this build is taken up now.
          return takePending(withWork({ ...m, start: e.figure.version === m.work?.figure.version ? m.start : null }, (w) => ({ ...w, figure: e.figure })));
        case "info":
          // A new size: the view fits (or stays within) the new sheet.
          return [refit(withWork(m, (w) => ({ ...w, info: e.info }))), []];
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
      // In history the canvas is for looking.
      if (m.past !== null) return [m, []];
      if (msg.phase === "down") {
        if (m.past !== null) return [m, []];
        const pan = m.tool.mode === "pan" || msg.button === 1;
        if (pan) return [{ ...m, gesture: { kind: "pan", from: screen, view: m.view } }, []];
        switch (m.tool.mode) {
          case "paint": {
            const [id, m2] = fresh(m, "s");
            const size = m.sizes[m.tool.layer] ?? m.kind?.layers.find((l) => l.id === (m.tool as { layer: string }).layer)?.size ?? 20;
            const stroke: Stroke = { id, size, points: [round(p)], ...(m.tool.erase ? { erase: true } : {}) };
            return [{ ...m2, gesture: { kind: "paint", stroke, layer: m.tool.layer, t: msg.t, ...(msg.playing && { playing: msg.playing }) } }, []];
          }
          case "mark":
            return [{ ...m, gesture: { kind: "mark", shape: m.tool.shape, points: [p], t: msg.t, ...(msg.playing && { playing: msg.playing }) } }, []];
          case "label": {
            // A click elsewhere first keeps what was typed in the open label.
            if (m.labelDraft !== null) {
              const [kept, fx] = update(m, { type: "labelCommit" });
              const [next, fx2] = update(kept, msg);
              return [next, [...fx, ...fx2]];
            }
            return [{ ...m, labelDraft: { at: round(p), text: "", ...(msg.playing && { playing: msg.playing }) } }, []];
          }
        }
        return [m, []];
      }
      const g = m.gesture;
      if (msg.phase === "move") {
        if (g === null) return [{ ...m, hover: p }, []];
        switch (g.kind) {
          case "pan":
            return [{ ...m, fitted: false, view: clampView(m, { ...g.view, x: g.view.x + screen[0] - g.from[0], y: g.view.y + screen[1] - g.from[1] }) }, []];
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
          // A stroke is part of the message being written: typed, it goes in at the caret; talking, among the words said while it was drawn.
          const s = g.stroke;
          return addMark(done, { kind: "paint", layer: g.layer, size: s.size, points: s.points, ...(s.erase === true ? { erase: true } : {}) }, g.t, msg.t, g.playing);
        }
        case "mark":
          return addMark(done, shapeOf(g.shape, g.shape === "arrow" ? [g.points[0]!, ...g.points.slice(1), p] : [...g.points, p], CLICK_SLOP / m.view.scale), g.t, msg.t, g.playing);
      }
      return [done, []];
    }

    case "wheel": {
      if (msg.zoom) {
        const fit = fitView(m).scale;
        const scale = Math.min(8, Math.max(fit, m.view.scale * Math.exp(-msg.dy * 0.01)));
        // Keep the work point under the cursor fixed: screen = work * scale + offset.
        const wx = (msg.x - m.view.x) / m.view.scale;
        const wy = (msg.y - m.view.y) / m.view.scale;
        const view = clampView(m, { scale, x: msg.x - wx * scale, y: msg.y - wy * scale });
        // Zoomed all the way out is the fitted view, which follows the window.
        return [{ ...m, fitted: scale <= fit, view }, []];
      }
      return [{ ...m, fitted: false, view: clampView(m, { ...m.view, x: m.view.x - msg.dx, y: m.view.y - msg.dy }) }, []];
    }

    case "tool":
      return [{ ...m, tool: msg.tool, labelDraft: null }, []];
    case "size":
      return [{ ...m, sizes: { ...m.sizes, [msg.layer]: msg.size } }, []];
    case "undo": {
      // The message as it was before the last change: typing, a stroke, a label, a pointing.
      const c = m.composer;
      const prev = m.undo.at(-1);
      if (prev === undefined) return [m, []];
      // While talking only marks change (the words are the recording's): take back the marks alone.
      // Otherwise a new gen, so the editable text is made afresh from the model; the thread is now's.
      const after: Composer = c.recording !== null ? { ...c, marks: prev.marks } : { ...prev, thread: c.thread, caret: null, gen: c.gen + 1 };
      // The text box is made afresh: put the caret back in it, so the next ⌘Z (or typing) goes on there.
      return [{ ...m, composer: after, undo: m.undo.slice(0, -1), redo: [...m.redo, { before: c, after }], typing: false }, c.recording !== null ? [] : [{ type: "focusComposer" }]];
    }
    case "redo": {
      // Only while the message is as the undo left it; anything since clears the way back.
      const top = m.redo.at(-1);
      if (top === undefined) return [m, []];
      if (!sameMessage(top.after, m.composer)) return [{ ...m, redo: [] }, []];
      // The exact message from before the undo (its own gen differs from now's, so the editable spans are made afresh).
      // While talking, only the marks come back (the recording goes on as it is).
      const back = m.composer.recording !== null ? { ...m.composer, marks: top.before.marks } : top.before;
      return [{ ...m, composer: back, undo: [...m.undo, top.after], redo: m.redo.slice(0, -1), typing: false }, m.composer.recording !== null ? [] : [{ type: "focusComposer" }]];
    }
    case "show":
      return [{ ...m, layersShown: { paint: msg.paint ?? m.layersShown.paint, render: msg.render ?? m.layersShown.render } }, []];
    case "viewReset":
      return [{ ...m, fitted: true, view: fitView(m) }, []];
    case "stageSize":
      return [refit({ ...m, stage: { width: msg.width, height: msg.height } }), []];

    case "composeText": {
      const old = m.composer.segments[msg.index];
      if (old === undefined || !("text" in old) || old.text === msg.text) return [m, []];
      const segments = m.composer.segments.map((s, i) => (i === msg.index && "text" in s ? { text: msg.text } : s));
      // Typing is one undo step per word: a space (or a deletion run's end) closes it.
      return [changed(m, { ...m, composer: { ...m.composer, segments } }, !/\s$/.test(msg.text)), []];
    }
    case "pasteReady": return [{ ...m }, []];
    case "pasteImage":
      return addMark(m, { kind: "image", src: msg.src }, msg.t);
    case "composeRemoveMark":
      return [changed(m, { ...m, composer: withoutMark(m.composer, msg.mark) }), []];
    case "composeThread":
      return [{ ...m, composer: { ...m.composer, thread: msg.thread }, focus: msg.thread ?? m.focus }, []];
    case "send": {
      const c = m.composer;
      // While talking: stop, and send once the words are in.
      if (c.recording !== null) {
        if (c.recording.sendWhenReady === true) return [m, []];
        const marked = { ...m, composer: { ...c, recording: { ...c.recording, sendWhenReady: true } } };
        return c.recording.state === "recording" ? update(marked, { type: "voiceStop", t: msg.t ?? c.recording.startedAt }) : [marked, []];
      }
      // Line breaks inside the message are kept; whitespace at its two ends is not (a text box leaves a trailing newline).
      const raw = composerParts(c);
      const parts = raw
        .map((p, i) => ("text" in p ? { text: i === 0 ? p.text.trimStart() : i === raw.length - 1 ? p.text.trimEnd() : p.text } : p))
        .map((p, i, all) => ("text" in p && all.length === 1 ? { text: p.text.trim() } : p))
        .filter((p, i, all) => !("text" in p) || p.text !== "" || all.length === 1);
      if (parts.every((p) => "text" in p && p.text.trim() === "")) return [m, []];
      const [id, m2] = fresh(m, "req");
      // A drawing has one conversation: everything goes to it.
      const seen = seenView(m);
      // The live figure's state is added as the message is posted (main.tsx): it is outside the model.
      const body = { thread: CHAT_THREAD, parts, marks: c.marks, ...(c.speech === null ? {} : { speech: c.speech }), ...(seen === null ? {} : { view: seen }) };
      return [
        { ...m2, composer: { ...EMPTY_COMPOSER, thread: c.thread, gen: c.gen + 1 }, undo: [], redo: [], typing: false, pending: { ...m2.pending, [id]: "message" }, unsent: { ...m2.unsent, [id]: c } },
        [{ type: "http", id, method: "POST", path: "/api/message", body }, ...(msg.keepFocus ? [{ type: "focusComposer" } as const] : [])],
      ];
    }
    case "focus":
      return [{ ...m, focus: msg.thread, composer: { ...m.composer, thread: msg.thread } }, []];
    case "start": {
      if (msg.version !== undefined && msg.start !== null && msg.version !== m.work?.figure.version) return [{ ...m, pendingStart: { start: msg.start, version: msg.version } }, []];
      // A failure of a start since replaced (another was asked for meanwhile) changes nothing.
      if (msg.failed !== undefined && msg.gen !== undefined && msg.gen !== m.startGen) return [m, []];
      if (msg.failed !== undefined) return [{ ...m, start: null, pendingStart: null, startGen: m.startGen + 1, toast: msg.failed }, [{ type: "later", ms: 6000, msg: { type: "toast", text: null } }]];
      // In history the drawing is the commit's, for looking: a link or a tag there starts nothing.
      if (m.past !== null && msg.start !== null && msg.failed === undefined) return [m, []];
      // A state link is checked against the figure as it is now: one that no longer applies starts nothing, and says why.
      const linked = msg.start !== null && "state" in msg.start ? resolveState(msg.start.state, stateContext(m)) : null;
      if (linked !== null && linked.state === null) return [{ ...m, toast: `That state no longer applies to the figure: ${linked.problems.join("; ")}` }, [{ type: "later", ms: 8000, msg: { type: "toast", text: null } }]];
      // A state that includes a view (a preset's \`view\` param, the view a message was sent from, a link's view) brings the editor's view there.
      const view = linked?.state?.view !== undefined ? viewFromParam(linked.state.view) : startView(m, msg.start);
      // What the person asks for now replaces a start still waiting for its build.
      return [{ ...m, start: msg.start, selectedMark: null, pendingStart: null, startGen: m.startGen + 1, ...(view === null ? {} : { view: clampView(m, view), fitted: false }) }, []];
    }
    case "figureRun":
      return [{ ...m, figureRun: { version: msg.version, ok: msg.ok, ...(msg.error === undefined ? {} : { error: msg.error }) } }, []];
    case "composeEnd":
      return [{ ...m, composer: { ...m.composer, caret: null } }, []];
    case "composeCaret":
      return [{ ...m, composer: { ...m.composer, caret: { index: msg.index, offset: msg.offset } } }, []];
    case "panel": {
      // The chat tab writes into the chat thread; back on threads, the composer follows the focused thread.
      const thread = msg.panel === "chat" ? CHAT_THREAD : m.focus === CHAT_THREAD ? null : m.focus;
      return [{ ...m, panel: msg.panel, focus: msg.panel === "chat" ? CHAT_THREAD : thread, composer: { ...m.composer, thread } }, []];
    }
    case "showMark": {
      if (msg.shape.kind === "image") return [m, []];
      // Pan so the mark sits near the middle (the zoom stays), and light it for a moment.
      const lit = { ...m, flashMark: msg.mark, selectedMark: m.selectedMark === msg.mark ? null : msg.mark, hoverMark: null };
      if (m.stage === null) return [lit, [{ type: "later", ms: 1600, msg: { type: "flashEnd", mark: msg.mark } }]];
      const [cx, cy] = shapeCenter(msg.shape);
      const s = m.view.scale;
      const view = clampView(m, { scale: s, x: m.stage.width / 2 - cx * s, y: m.stage.height / 2 - cy * s });
      return [{ ...lit, view, fitted: false }, [{ type: "later", ms: 1600, msg: { type: "flashEnd", mark: msg.mark } }]];
    }
    case "flashEnd":
      return m.flashMark === msg.mark ? [{ ...m, flashMark: null }, []] : [m, []];
    case "chooseModel": {
      // Shown at once; the server's agent status confirms it.
      const [id, m2] = fresh(m, "req");
      const shown = withWork(m2, (w) => ({ ...w, agent: { ...w.agent, model: msg.model } }));
      return [{ ...shown, pending: { ...shown.pending, [id]: "model" } }, [{ type: "http", id, method: "POST", path: "/api/agent/model", body: { model: msg.model } }]];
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
      // Marks made while talking (strokes too) belong to words that will not come: they go too.
      const r = m.composer.recording;
      const composer = { ...m.composer, recording: null, marks: r === null ? m.composer.marks : m.composer.marks.filter((k) => k.t === undefined) };
      const next = { ...m, composer, tool: r?.toolBefore ?? m.tool };
      return msg.type === "voiceCancel" ? [next, [{ type: "voice", action: "cancel" }]] : [{ ...next, toast: `voice: ${msg.message}` }, [{ type: "later", ms: 6000, msg: { type: "toast", text: null } }]];
    }

    case "hoverMessage":
      return m.hoverMessage === msg.message ? [m, []] : [{ ...m, hoverMessage: msg.message }, []];
    case "toggleMarks":
      // Hiding ends this hover too, so the marks go at once; they come back on the next hover.
      return [{ ...m, markToggles: { ...m.markToggles, [msg.message]: msg.shown }, hoverMessage: msg.shown ? m.hoverMessage : null }, []];
    case "hoverMark":
      return m.hoverMark === msg.mark ? [m, []] : [{ ...m, hoverMark: msg.mark }, []];
    case "labelText":
      return m.labelDraft === null ? [m, []] : [{ ...m, labelDraft: { ...m.labelDraft, text: msg.text } }, []];
    case "labelCancel":
      return [{ ...m, labelDraft: null }, []];
    case "labelCommit": {
      const d = m.labelDraft;
      if (d === null || (msg.at !== undefined && (msg.at[0] !== d.at[0] || msg.at[1] !== d.at[1]))) return [m, []];
      // A label is a mark in the message ("call this Varrow"); an empty one is dropped.
      if (d.text.trim() === "") return [{ ...m, labelDraft: null }, []];
      return addMark({ ...m, labelDraft: null }, { kind: "label", at: d.at, text: d.text.trim() }, 0, undefined, d.playing);
    }

    case "historyAt":
      return msg.sha === null ? [{ ...m, past: null }, []] : goToPast(m, msg.sha);
    case "historyStep": {
      const list = m.work?.history ?? [];
      const at = m.past === null ? -1 : list.findIndex((c) => c.sha === m.past!.sha);
      const next = list[Math.min(list.length - 1, Math.max(0, at + msg.delta))];
      if (next === undefined || (m.past !== null && next.sha === m.past.sha)) return [m, []];
      return goToPast(m, next.sha);
    }

    case "key": {
      if (msg.key === "Escape") {
        if (m.labelDraft !== null) return [{ ...m, labelDraft: null }, []];
        if (m.gesture !== null) return [{ ...m, gesture: null }, []];
        if (m.past !== null) return [{ ...m, past: null }, []];
        return [m, []];
      }
      // Enter sends the message from anywhere but a text field (those handle their own Enter).
      if (msg.key === "Enter" && !msg.meta && !msg.shift && m.past === null) return update(m, { type: "send", ...(msg.t === undefined ? {} : { t: msg.t }) });
      if (msg.key === "ArrowLeft") return update(m, { type: "historyStep", delta: 1 });
      if (msg.key === "ArrowRight" && m.past !== null) return update(m, { type: "historyStep", delta: -1 });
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
        if (kind === "message" && sent !== undefined) {
          // The message goes back in the box, unless the person has started another.
          const empty = composerParts(base.composer).every((p) => "text" in p && p.text.trim() === "");
          const back = empty ? { ...base, composer: { ...sent, gen: base.composer.gen + 1 } } : base;
          return [{ ...back, toast: `message not sent (${text})${empty ? "; it is back in the box" : ""}` }, empty ? [clear, { type: "focusComposer" }] : [clear]];
        }
        const failed = kind === "transcribe" ? withLiveText(base) : base;
        const toasted = { ...failed, toast: `${kind ?? "request"}: ${text}` };
        // Send was pressed while talking: the live words go instead.
        if (kind === "transcribe" && base.composer.recording?.sendWhenReady === true) {
          const [sent, fx] = update(toasted, { type: "send", keepFocus: true });
          return [sent, [clear, ...fx]];
        }
        return [toasted, [clear]];
      }
      switch (kind) {
        case "message": {
          // Show the thread; the composer stays where it was (a new thread's next message is new too).
          const thread = (msg.data as { thread: string }).thread;
          return [{ ...base, focus: base.panel === "chat" ? base.focus : thread }, []];
        }
        case "transcribe": {
          const pressed = base.composer.recording?.sendWhenReady === true;
          const next = transcribed(base, msg.data as TranscribeResult);
          return pressed ? update(next, { type: "send", keepFocus: true }) : [next, [{ type: "focusComposer" }]];
        }
        case "at": {
          const d = msg.data as { entries: WorkSnapshot["entries"]; figure: FigureState | null };
          // A late answer for a commit stepped past is dropped.
          if (base.past === null || base.past.sha !== base.pastRequests[msg.id]) return [{ ...base, pastRequests: dropKey(base.pastRequests, msg.id) }, []];
          return [{ ...base, pastRequests: dropKey(base.pastRequests, msg.id), past: { ...base.past, entries: d.entries, figure: d.figure } }, []];
        }
        default:
          return [base, []];
      }
    }
    case "toast":
      return [{ ...m, toast: msg.text }, msg.text === null ? [] : [{ type: "later", ms: 5000, msg: { type: "toast", text: null } }]];
  }
}

/** What a state link is resolved against: the figure on the page and the states its messages recorded. */
export function stateContext(m: Pick<Model, "work">): StateContext {
  const manifest = m.work?.figure.manifest;
  return {
    accepts: manifest?.accepts,
    moments: manifest?.moments,
    message: (id) => m.work?.entries.find((e): e is MessageEntry => e.type === "message" && e.id === id)?.figure,
  };
}

/** A start that waited for a build is taken up once the page has that build. */
function takePending(m: Model): Result {
  const p = m.pendingStart;
  return p !== null && p.version === m.work?.figure.version ? update({ ...m, pendingStart: null }, { type: "start", start: p.start }) : [m, []];
}

/** The message a start names, among the work's entries. */
export function startMessage(m: Pick<Model, "work">, start: Start | null) {
  if (start === null || !("message" in start)) return undefined;
  return m.work?.entries.find((e) => e.type === "message" && e.id === start.message && e.figure !== undefined) as (import("../../shared/journal.js").MessageEntry & { figure: import("../../shared/journal.js").FigureAt }) | undefined;
}

/** The view a start brings the editor to, for a figure that draws the view; null to leave it. */
function startView(m: Model, start: Start | null): Model["view"] | null {
  const manifest = m.work?.figure.manifest;
  if (start === null || manifest?.accepts?.params?.["view"]?.type !== "text") return null;
  if ("preset" in start) return viewFromParam(manifest.moments?.[start.preset]?.params?.["view"]);
  if ("state" in start) return null;
  const seen = startMessage(m, start)?.view;
  return seen === undefined ? null : { scale: seen.scale, x: -seen.x * seen.scale + 0, y: -seen.y * seen.scale + 0 };
}

/** Look at the work as of `sha`; what was shown stays until the commit's conversation and drawing arrive. */
function goToPast(m: Model, sha: string): Result {
  const [id, m2] = fresh(m, "req");
  const prev = m2.past;
  const past = { sha, entries: prev?.entries ?? [], ...(prev?.figure === undefined ? {} : { figure: prev.figure }) };
  return [{ ...m2, labelDraft: null, gesture: null, pending: { ...m2.pending, [id]: "at" }, pastRequests: { ...m2.pastRequests, [id]: sha }, past }, [{ type: "http", id, method: "GET", path: `/api/at/${sha}` }]];
}

function dropKey<T>(r: Record<string, T>, key: string): Record<string, T> {
  const out = { ...r };
  delete out[key];
  return out;
}

/** The composer without a mark: its chip, its span's end, and the mark itself. */
function withoutMark(c: Composer, id: string): Composer {
  const segments = c.segments.filter((s) => !(("mark" in s && s.mark === id) || ("end" in s && s.end === id)));
  return { ...c, segments: mergeText(segments), marks: c.marks.filter((k) => k.id !== id), caret: null, gen: c.gen + 1 };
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
