// view: the page as a function of the Model. Event handlers only turn DOM
// events into Msgs (converting screen points to work units); nothing here
// keeps state, except the figure host, which mounts dapple's figure.
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import type { AgentEntry, Entry, Mark, MessageEntry, Part, Shape, Thread, Vec2 } from "../../shared/journal.js";
import { escapeHtml, markdownHtml } from "./markdown.js";
import type { Piece } from "./markdown.js";
import { author, CHAT_THREAD, conversation, describeFigure, markNumbers, replayRecipe, shapeCenter, threads as foldThreads } from "../../shared/journal.js";
import type { LayerDef } from "../../shared/kinds.js";
import type { Stroke } from "../../shared/work.js";
import { mediumOf } from "../../shared/work.js";
import type { Dispatch } from "../tea.js";
import type { Model, Msg, Past, Segment, Tool } from "./model.js";
import { composerParts } from "./model.js";
import { sameMessage, seenView, startMessage, stateContext } from "./update.js";
import { resolveState, stateLinks, stateRecipe } from "../../shared/state-link.js";
import { FigureControls } from "./figure-controls.js";
import type { Commit } from "../../shared/protocol.js";
import { ModelMenu } from "../model-menu.js";
import { FigureHost } from "./figure-host.js";
import type { StartSpec } from "./figure-host.js";
import { markPosition } from "./live.js";
import { ParamsPanel } from "./params-panel.js";
import type { FigureState } from "../../shared/protocol.js";
import { paste, preview } from "../paste.js";
import { at, networkWait } from "../base.js";

type D = Dispatch<Msg>;

const MARK_COLOR = "#d6336c";
const AGENT_MARK_COLOR = "#1c7ed6";



/** The composer's marks, numbered after `start` (the marks already in the thread it replies to). */
function composerMarkNumbers(m: Model, start: number): Map<string, number> {
  const placed = m.composer.segments.flatMap((s) => ("mark" in s ? [s.mark] : []));
  // Marks made while talking are placed among the words only when the transcript comes: until then they follow, in the order made.
  const waiting = m.composer.marks.filter((k) => !placed.includes(k.id)).map((k) => k.id);
  return markNumbers([{ parts: [...placed, ...waiting].map((mark) => ({ mark })), marks: m.composer.marks }], start);
}

/** What a mark's chip says: its shape, or for a stroke painted while talking, its layer. */
function chipName(shape: Shape | undefined): string {
  if (shape === undefined) return "mark";
  if (shape.kind === "paint") return shape.erase === true ? `erase ${shape.layer}` : shape.layer;
  if (shape.kind === "label") return `“${shape.text}”`;
  return shape.kind;
}

function pts(points: readonly Vec2[]): string {
  return points.map((p) => `${p[0]},${p[1]}`).join(" ");
}

function now(): number {
  return performance.now();
}

// --- the stage ----------------------------------------------------------------

function strokeEl(s: Stroke, color: string): JSX.Element {
  const first = s.points[0]!;
  if (s.points.length === 1) return <circle key={s.id} cx={first[0]} cy={first[1]} r={s.size / 2} fill={color} />;
  return <polyline key={s.id} points={pts(s.points)} fill="none" stroke={color} stroke-width={s.size} stroke-linecap="round" stroke-linejoin="round" />;
}

/** One layer's paint: its strokes in order, erasing ones cutting what came before, through a mask. */
function LayerPaint({ layer, strokes, width, height }: { layer: LayerDef; strokes: readonly Stroke[]; width: number; height: number }): JSX.Element | null {
  if (strokes.length === 0) return null;
  const id = `mask-${layer.id}`;
  return (
    <g data-layer={layer.id}>
      <mask id={id} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
        {strokes.map((s) => strokeEl(s, s.erase === true ? "black" : "white"))}
      </mask>
      <rect x={0} y={0} width={width} height={height} fill={layer.color} mask={`url(#${id})`} />
    </g>
  );
}

function shapeEl(shape: Shape, color: string, label: string, key: string, scale: number): JSX.Element {
  const r = 9 / scale;
  const w = 3 / scale;
  const badge = (at: Vec2): JSX.Element => (
    <g transform={`translate(${at[0]},${at[1]})`}>
      <g class="badge">
        <circle r={r} fill={color} stroke="white" stroke-width={w / 2} />
        <text text-anchor="middle" dominant-baseline="central" font-size={11 / scale} fill="white" font-weight="700">
          {label}
        </text>
      </g>
    </g>
  );
  switch (shape.kind) {
    case "image": return <g />;
    case "point":
      return <g key={key} data-mark={key}>{badge(shape.at)}</g>;
    case "path":
      return (
        <g key={key} data-mark={key}>
          <polyline points={pts(shape.points)} fill="none" stroke={color} stroke-width={w} stroke-linecap="round" stroke-linejoin="round" />
          {badge(shape.points[0]!)}
        </g>
      );
    case "area":
      return (
        <g key={key} data-mark={key}>
          <polygon points={pts(shape.points)} fill={color} fill-opacity={0.15} stroke={color} stroke-width={w} stroke-dasharray={`${6 / scale} ${4 / scale}`} />
          {badge(shape.points[0]!)}
        </g>
      );
    case "paint": {
      // The stroke is drawn with its layer's paint; here its number, and an erasing stroke's outline (it has nothing to cut on the drawing).
      const first = shape.points[0]!;
      const dash = `${4 / scale} ${3 / scale}`;
      return (
        <g key={key} data-mark={key}>
          {shape.erase === true &&
            (shape.points.length === 1 ? (
              <circle cx={first[0]} cy={first[1]} r={shape.size / 2} fill="none" stroke={color} stroke-width={w} stroke-dasharray={dash} />
            ) : (
              <polyline points={pts(shape.points)} fill="none" stroke={color} stroke-width={w} stroke-dasharray={dash} stroke-linecap="round" stroke-linejoin="round" />
            ))}
          {badge(first)}
        </g>
      );
    }
    case "label": {
      // A tag beside its number: a name to letter there, not the lettering itself.
      const fs = 13 / scale;
      return (
        <g key={key} data-mark={key}>
          {badge(shape.at)}
          <text x={shape.at[0] + r + 4 / scale} y={shape.at[1]} dominant-baseline="central" font-size={fs} font-weight="600" fill={color} stroke="white" stroke-width={3 / scale} paint-order="stroke">
            “{shape.text}”
          </text>
        </g>
      );
    }
    case "arrow": {
      const [x1, y1] = shape.from;
      const [x2, y2] = shape.to;
      const a = Math.atan2(y2 - y1, x2 - x1);
      const h = 14 / scale;
      const head = [
        [x2, y2],
        [x2 - h * Math.cos(a - 0.4), y2 - h * Math.sin(a - 0.4)],
        [x2 - h * Math.cos(a + 0.4), y2 - h * Math.sin(a + 0.4)],
      ] as Vec2[];
      return (
        <g key={key} data-mark={key}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} stroke-width={w} />
          <polygon points={pts(head)} fill={color} />
          {badge(shape.from)}
        </g>
      );
    }
  }
}

/** A mark as the canvas shows it: its number, color, whose message, and the words around it there. */
type Shown = { mark: Mark; n: number; color: string; sent: boolean; message: string | null };

/** The start the model asks for, as the figure host mounts it: the recipe and where its recorded inputs are served. */
function startSpec(m: Model, figure: FigureState): StartSpec | null {
  const start = m.start;
  if (start === null) return null;
  if ("preset" in start) {
    const recipe = figure.manifest?.moments?.[start.preset];
    if (recipe === undefined) return null;
    return { key: `the preset “${start.preset}”`, preset: start.preset, recipe, inputsUrl: recipe.inputs === undefined ? null : `${at("/api/preset/inputs")}?v=${figure.version}&name=${encodeURIComponent(start.preset)}` };
  }
  if ("state" in start) {
    // A state link, resolved against the figure as it is (update refused it already if it no longer applies).
    const { state } = resolveState(start.state, stateContext(m));
    if (state === null) return null;
    const inputs = state.inputs;
    const inputsUrl = inputs === undefined ? null : "preset" in inputs ? `${at("/api/preset/inputs")}?v=${figure.version}&name=${encodeURIComponent(inputs.preset)}` : "file" in inputs ? `${at("/api/inputs")}?file=${encodeURIComponent(inputs.file)}` : at(`/${inputs.path}`);
    return { key: "that state", preset: state.preset ?? null, recipe: stateRecipe(state), inputsUrl, fresh: state.fresh, ...(state.play === true ? { play: true } : {}) };
  }
  const msg = startMessage(m, start);
  if (msg === undefined) return null;
  const point = msg.marks.find((k) => k.id === start.mark);
  const { inputs, ...recipe } = replayRecipe(msg.figure, point?.tick);
  if (!inputs && point?.params) recipe.params = { ...recipe.params, ...point.params };
  // It is the preset it names only while the figure still has that preset, with the same recipe.
  const named = point || msg.figure.preset === undefined ? undefined : figure.manifest?.moments?.[msg.figure.preset];
  const preset = named !== undefined && (named.seed ?? 42) === recipe.seed && (named.at ?? recipe.at) === recipe.at ? (msg.figure.preset ?? null) : null;
  return { key: "that message's state", preset, recipe, inputsUrl: inputs === undefined ? null : at(`/${inputs}`) };
}

// Selection offsets are relative to one node. The model stores an offset
// into the whole segment's textContent, including any earlier siblings.
function liveCaret() {
  const segment = document.activeElement?.closest<HTMLElement>(".seg-text");
  const sel = getSelection();
  if (!segment || !sel?.focusNode || !segment.contains(sel.focusNode)) return null;
  const before = document.createRange();
  before.selectNodeContents(segment);
  before.setEnd(sel.focusNode, sel.focusOffset);
  return { index: Number(segment.dataset["segment"]), offset: before.toString().length };
}

function Stage({ m, d, shownMarks }: { m: Model; d: D; shownMarks: Shown[] }): JSX.Element {
  const info = m.work!.info;
  const kind = m.kind!;
  const ref = useRef<HTMLDivElement>(null);
  const draftAt = m.labelDraft?.at;
  // Screen pixels from the stage's corner; update turns them into work units with the current view.
  const toStage = (e: { clientX: number; clientY: number }): Vec2 => {
    const r = ref.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  // Where a hand press began, until it drags far enough to be a pan.
  const handDown = useRef<[number, number] | null>(null);
  const pointer = (phase: "down" | "move" | "up") => (e: PointerEvent) => {
    const target = e.target as Element;
    if (target.closest(".figure-error, input, button, select, label, a")) return;
    if (phase === "down" && tool.mode !== "pan" && e.button !== 1) {
      const sheet = ref.current!.querySelector(".sheet")!.getBoundingClientRect();
      if (e.clientX < sheet.left || e.clientX >= sheet.right || e.clientY < sheet.top || e.clientY >= sheet.bottom) return;
      // Read before pointer capture or a label input can move focus.
      const caret = liveCaret();
      d(caret ? { type: "composeCaret", ...caret } : { type: "composeEnd" });
      if (caret && tool.mode !== "label") e.preventDefault();
    }
    const hand = tool.mode === "pan" && e.button !== 1;
    // A declared drag belongs to the figure. Middle drag still moves the sheet.
    if (hand && target.closest(".dapple-stage") && (accepts?.pointer?.includes("drag") || accepts?.pinch)) return;
    // Capturing would take the click from the drawing: the hand captures only once it drags (other tools at once).
    if (phase === "down" && !hand) (e.currentTarget as Element).setPointerCapture(e.pointerId);
    if (phase === "down" && hand) handDown.current = [e.clientX, e.clientY];
    if (phase === "up") handDown.current = null;
    if (phase === "move" && hand && handDown.current !== null && Math.hypot(e.clientX - handDown.current[0], e.clientY - handDown.current[1]) > 4) {
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      handDown.current = null;
    }
    const [x, y] = toStage(e);
    // Keep the gesture tick even when paused. The person can step before sending.
    const playing = phase === "down" && !hand ? markPosition() : null;
    d({ type: "pointer", phase, x, y, t: now(), button: e.button, shift: e.shiftKey, ...(playing === null ? {} : { playing }) });
  };
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const wheel = (e: WheelEvent): void => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      const [x, y] = toStage(e);
      d({ type: "wheel", x, y, dx: e.deltaX, dy: e.deltaY, zoom: e.ctrlKey || e.metaKey });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const observer = new ResizeObserver(() => d({ type: "stageSize", width: el.clientWidth, height: el.clientHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const g = m.gesture;
  const tool = m.tool;
  const brush = tool.mode === "paint" ? (m.sizes[tool.layer] ?? kind.layers.find((l) => l.id === tool.layer)?.size ?? 20) : 0;
  const scale = m.view.scale;
  // In history, the drawing as of that commit (now's stays up until it loads); "" when that commit had none.
  const past = m.past;
  const shownFigure = past === null || past.figure === undefined ? m.work!.figure : past.figure;
  const accepts = shownFigure?.manifest?.accepts;
  // Strokes are marks in messages: the one being written and the focused thread's, drawn in their layers' colors.
  const strokes = (layer: string): Stroke[] => [
    ...shownMarks.flatMap(({ mark }) => (mark.shape.kind === "paint" && mark.shape.layer === layer ? [{ id: mark.id, size: mark.shape.size, points: mark.shape.points, ...(mark.shape.erase === true ? { erase: true } : {}) }] : [])),
    ...(g?.kind === "paint" && g.layer === layer ? [g.stroke] : []),
  ];
  // Lit: the mark whose chip is hovered, or every mark of the hovered message.
  const isHot = (s: Shown): boolean => s.mark.id === m.hoverMark || s.mark.id === m.flashMark || (s.message !== null && s.message === m.hoverMessage);
  const anyHot = shownMarks.some(isHot);
  const cursor = tool.mode === "pan" || g?.kind === "pan" ? "grab" : tool.mode === "label" ? "text" : "crosshair";
  return (
    <div class={`stage ${past !== null ? "past" : ""} ${tool.mode === "pan" && past === null ? "use" : ""}`} ref={ref} style={{ cursor: past !== null ? "default" : cursor }} onPointerDown={pointer("down")} onPointerMove={pointer("move")} onPointerUp={pointer("up")} onPointerLeave={() => d({ type: "pointer", phase: "leave", x: 0, y: 0, t: now() })}>
      <div class="sheet" style={{ width: `${info.width}px`, height: `${info.height}px`, transform: `translate(${m.view.x}px, ${m.view.y}px) scale(${scale})` }}>
        <div class="base" style={{ background: kind.base.color }} />
      </div>
      {/* In the stage, not the sheet: a drawing that draws the view itself is the stage's size; the host places each figure. */}
      {m.layersShown.render && shownFigure?.version && <FigureHost figure={shownFigure} start={past ? null : startSpec(m, shownFigure)} startGen={m.startGen} history={!!past} medium={mediumOf(info)} width={info.width} height={info.height} view={m.view} stage={m.stage} d={d} />}
      <div class="sheet over" style={{ width: `${info.width}px`, height: `${info.height}px`, transform: `translate(${m.view.x}px, ${m.view.y}px) scale(${scale})` }}>
        {m.labelDraft !== null && (
          // Keyed by place, so each draft is its own input and its blur names it.
          <input
            key={`${draftAt![0]},${draftAt![1]}`}
            class="label-input"
            style={{ left: `${m.labelDraft.at[0]}px`, top: `${m.labelDraft.at[1]}px` }}
            value={m.labelDraft.text}
            placeholder="name…"
            ref={(el) => el?.focus()}
            onPointerDown={(e) => e.stopPropagation()}
            onInput={(e) => d({ type: "labelText", text: e.currentTarget.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") d({ type: "labelCommit" });
              if (e.key === "Escape") d({ type: "labelCancel" });
            }}
            onBlur={() => d({ type: "labelCommit", at: draftAt! })}
          />
        )}
      </div>
      {/* Its own layer over the drawing, not part of it: the marks and strokes of the conversation, in the picture's coordinates. */}
      <svg class="overlay">
        <g transform={`translate(${m.view.x} ${m.view.y}) scale(${scale})`}>
          <g class="paint" opacity={m.layersShown.paint}>
            {kind.layers.map((layer) => (
              <LayerPaint key={layer.id} layer={layer} strokes={strokes(layer.id)} width={info.width} height={info.height} />
            ))}
          </g>
          <g class={`marks ${anyHot ? "has-hot" : ""}`}>
            {shownMarks.map((s) => {
              const shape = s.mark.shape;
              if (shape.kind === "image") return null;
              return (
              <g key={s.mark.id} class={`mark ${isHot(s) ? "hot" : ""} ${s.sent ? "sent" : ""}`}>
                {shapeEl(s.mark.shape, s.color, String(s.n), s.mark.id, scale)}
                {/* Its chip was clicked: rings that pulse out from it, so the eye finds it. */}
                {s.mark.id === m.flashMark &&
                  [0, 1].map((i) => <circle key={`${m.flashMark}-${i}`} class={`flash-ring ring-${i}`} cx={shapeCenter(shape)[0]} cy={shapeCenter(shape)[1]} r={18 / scale} fill="none" stroke={s.color} stroke-width={3 / scale} />)}
              </g>
            ); })}
          </g>
          {g?.kind === "mark" && g.points.length > 0 && <g class="gesture">{gestureEl(g.shape, g.points, scale)}</g>}
          {m.hover !== null && tool.mode === "paint" && g?.kind !== "pan" && (
            <circle class="brush" cx={m.hover[0]} cy={m.hover[1]} r={brush / 2} fill="none" stroke={tool.erase ? "#c92a2a" : "#212529"} stroke-width={1 / scale} stroke-dasharray={tool.erase ? `${4 / scale} ${3 / scale}` : undefined} />
          )}
        </g>
      </svg>
      {past !== null && <Scrubber m={m} past={past} d={d} />}
      {past === null && m.work!.figure.error !== undefined && (
        <details class="figure-error">
          <summary>the agent's latest edit does not build; showing the last good drawing</summary>
          {m.work!.figure.error}
        </details>
      )}
      {m.figureRun !== null && !m.figureRun.ok && m.figureRun.version === m.work!.figure.version && <div class="figure-error">the drawing failed: {m.figureRun.error}</div>}
    </div>
  );
}

function gestureEl(shape: Tool extends infer T ? (T extends { mode: "mark"; shape: infer S } ? S : never) : never, points: Vec2[], scale: number): JSX.Element {
  const w = 2 / scale;
  if (shape === "arrow" && points.length > 1) return <line x1={points[0]![0]} y1={points[0]![1]} x2={points.at(-1)![0]} y2={points.at(-1)![1]} stroke={MARK_COLOR} stroke-width={w} />;
  if (shape === "area") return <polygon points={pts(points)} fill={MARK_COLOR} fill-opacity={0.1} stroke={MARK_COLOR} stroke-width={w} />;
  return <polyline points={pts(points)} fill="none" stroke={MARK_COLOR} stroke-width={w} />;
}

// --- toolbar ------------------------------------------------------------------

/** The latest exchange of a thread: its last message, and when that is the agent's, the message it answers. */
function latestExchange(messages: readonly MessageEntry[]): Set<string> {
  const last = messages.at(-1);
  if (last === undefined) return new Set();
  const out = new Set([last.id]);
  const before = messages.at(-2);
  if (last.by === "agent" && before !== undefined && before.by === "person") out.add(before.id);
  return out;
}

/** Whether a sent message's marks are on the canvas by default or by the person's choice (hovering aside). */
function marksShown(m: Model, msg: MessageEntry, latest: ReadonlySet<string>): boolean {
  return m.markToggles[msg.id] ?? latest.has(msg.id);
}

function redoable(m: Model): boolean {
  const top = m.redo.at(-1);
  return top !== undefined && sameMessage(top.after, m.composer);
}

/** An eye, open when a message's marks are kept on the picture; the same size either way, so nothing moves. */
function Eye({ open }: { open: boolean }): JSX.Element {
  const line = { fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" } as const;
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" {...line} />
      {open ? <circle cx="8" cy="8" r="2" {...line} /> : <path d="M3 13L13 3" {...line} />}
    </svg>
  );
}

/** Small line icons, drawn so they match each other (text arrows vary by font). */
function Icon({ name }: { name: "undo" | "redo" | "fit" }): JSX.Element {
  const line = { fill: "none", stroke: "currentColor", "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round" } as const;
  const body =
    name === "fit" ? (
      <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" {...line} />
    ) : (
      // A short hook: back (or on) along a curve, with a small head.
      <g transform={name === "redo" ? "translate(16 0) scale(-1 1)" : undefined}>
        <path d="M3.5 6.5h6a3.5 3.5 0 0 1 0 7H7" {...line} />
        <path d="M6 4L3.5 6.5L6 9" {...line} />
      </g>
    );
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {body}
    </svg>
  );
}

function same(a: Tool, b: Tool): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function Toolbar({ m, d }: { m: Model; d: D }): JSX.Element {
  const kind = m.kind!;
  const t = m.tool;
  const btn = (tool: Tool, label: JSX.Element | string, title: string, extra = "") => (
    <button class={`tool ${same(t, tool) ? "on" : ""} ${extra}`} title={title} data-tool={JSON.stringify(tool)}
      onMouseDown={(e) => { if (document.activeElement?.matches(".seg-text")) e.preventDefault(); }}
      onClick={() => d({ type: "tool", tool })}>
      {label}
    </button>
  );
  const layer = t.mode === "paint" ? kind.layers.find((l) => l.id === t.layer) : undefined;
  return (
    <div class="toolbar">
      {/* One set of tools: each puts a mark in the message being written. */}
      <div class="group">
        <div class="group-title">Mark your message</div>
        <div class="row">
          {btn({ mode: "mark", shape: "point" }, <><span class="glyph">•</span>Point</>, "Point at a place", "half")}
          {btn({ mode: "mark", shape: "arrow" }, <><span class="glyph">→</span>Arrow</>, "Drag an arrow: from here to there", "half")}
        </div>
        {kind.layers.map((l) =>
          btn(
            { mode: "paint", layer: l.id, erase: t.mode === "paint" && t.erase },
            <>
              <span class="swatch" style={{ background: l.color }} />
              {l.label}
            </>,
            l.hint ?? `Paint ${l.label.toLowerCase()}: rough strokes, as many as you like`,
          ),
        )}
        {/* Always there, so the sidebar does not move; they act on a brush, and are dimmed without one. */}
        <label class={`check ${t.mode === "paint" ? "" : "off"}`}>
          <input type="checkbox" disabled={t.mode !== "paint"} checked={t.mode === "paint" && t.erase} onChange={(e) => t.mode === "paint" && d({ type: "tool", tool: { ...t, erase: e.currentTarget.checked } })} /> erase
        </label>
        <label class={`slider ${t.mode === "paint" ? "" : "off"}`}>
          size
          <input type="range" min={2} max={160} disabled={t.mode !== "paint"} value={t.mode === "paint" ? (m.sizes[t.layer] ?? layer?.size ?? 20) : 20} onInput={(e) => t.mode === "paint" && d({ type: "size", layer: t.layer, size: Number(e.currentTarget.value) })} />
        </label>
        {btn({ mode: "label" }, <><span class="glyph">A</span>Label</>, "Name a place")}
      </div>
      <div class="group">
        {btn({ mode: "pan" }, <><span class="glyph">✋</span>Pan &amp; use</>, "Drag to pan (or scroll; pinch or ⌘-scroll to zoom). A click goes to the drawing: its switches and controls")}
        <div class="row">
          <button class="tool icon" title="Undo, in your message: typing, strokes, marks (⌘Z)" disabled={m.undo.length === 0} onClick={() => d({ type: "undo" })}>
            <Icon name="undo" />
          </button>
          <button class="tool icon" title="Redo (⇧⌘Z)" disabled={!redoable(m)} onClick={() => d({ type: "redo" })}>
            <Icon name="redo" />
          </button>
          <button class="tool icon" title="Fit the picture to the window" onClick={() => d({ type: "viewReset" })}>
            <Icon name="fit" />
          </button>
        </div>
      </div>
      {/* The figure's own controls, here and not over the drawing: its time, its presets, what it says of itself. */}
      {m.past === null && m.layersShown.render && m.work!.figure.manifest !== undefined && m.work!.figure.version !== "" && (
        <FigureControls manifest={m.work!.figure.manifest} version={m.work!.figure.version} seen={seenView(m)} d={d} />
      )}
      {/* Its parameters, when it declares any: they scroll in their own area, the tools above stay put. */}
      <ParamsPanel decl={(m.past?.figure ?? m.work!.figure).manifest?.accepts?.params} />
    </div>
  );
}

// --- conversation -------------------------------------------------------------

const STATE_LABEL: Record<Thread["state"], string> = {
  open: "waiting",
  working: "working",
  question: "question for you",
  done: "done",
  declined: "declined",
  resolved: "resolved",
};

/**
 * An agent's message: Markdown, one document per run of text and marks (an
 * image ends a run), so a mark stays inline in its sentence. The chips are in
 * the HTML; clicks and hovers on them are heard on the run.
 */
/**
 * An agent's text as pieces: its words, and each state link ([words](state:…)) as a chip that is a button. The
 * chip's HTML is written here from escaped text, after the Markdown is cleaned, so a link can carry no markup and
 * no address: it never navigates.
 */
function statePieces(text: string): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  // (A link written inside Markdown code is not one of these: it stays code.)
  for (const m of stateLinks(text)) {
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    const said = m.spec.split("&").join(", ");
    out.push({ chip: `<span class="state-link" role="button" tabindex="0" data-state="${escapeHtml(m.spec)}" title="Take the figure to this state: ${escapeHtml(said)}">${escapeHtml(m.words || said)}</span>` });
    from = m.index + m.link.length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

function AgentBody({ msg, focus, d, numbers, hover }: { msg: MessageEntry; focus: boolean; d: D; numbers: ReadonlyMap<string, number>; hover: string | null }): JSX.Element {
  const runs: (Piece[] | Extract<Part, { image: string }>)[] = [];
  for (const p of msg.parts) {
    if ("image" in p) {
      runs.push(p);
      continue;
    }
    const last = runs.at(-1);
    const run = Array.isArray(last) ? last : (runs.push([]), runs.at(-1) as Piece[]);
    if ("text" in p) run.push(...statePieces(p.text));
    else if ("mark" in p) {
      const mark = msg.marks.find((k) => k.id === p.mark);
      run.push({ chip: `<span class="chip ${focus ? "lit" : ""} ${hover === p.mark ? "hot" : ""}" role="button" tabindex="0" data-chip-mark="${escapeHtml(p.mark)}" title="${escapeHtml(mark?.shape.kind ?? "")}">${numbers.get(p.mark) ?? ""} ${escapeHtml(chipName(mark?.shape))}</span>` });
    } else run.push({ chip: `<span class="chip span-end" title="the words before this were said while drawing it">/${numbers.get(p.end) ?? ""}</span>` });
  }
  const chipOf = (e: Event): string | null => ((e.target as HTMLElement).closest?.("[data-chip-mark]") as HTMLElement | null)?.dataset["chipMark"] ?? null;
  const stateOf = (e: Event): string | null => ((e.target as HTMLElement).closest?.("[data-state]") as HTMLElement | null)?.dataset["state"] ?? null;
  return (
    <div class="body">
      {runs.map((r, i) =>
        Array.isArray(r) ? (
          <div
            key={i}
            class="md"
            dangerouslySetInnerHTML={{ __html: markdownHtml(r) }}
            onClick={(e) => {
              const state = stateOf(e);
              if (state !== null) return d({ type: "start", start: { state } });
              const id = chipOf(e);
              const mark = msg.marks.find((k) => k.id === id);
              if (mark !== undefined) d({ type: "showMark", mark: mark.id, shape: mark.shape });
            }}
            onKeyDown={(e) => {
              // A state link is a button: Enter or space presses it (and neither sends the message nor plays time).
              const state = stateOf(e);
              if ((e.key !== "Enter" && e.key !== " ") || e.repeat) return;
              if (state === null) {
                if (chipOf(e) !== null) {
                  e.preventDefault();
                  (e.target as HTMLElement).click();
                }
                return;
              }
              e.preventDefault();
              d({ type: "start", start: { state } });
            }}
            onMouseOver={(e) => {
              const id = chipOf(e);
              if (id !== null && id !== hover) d({ type: "hoverMark", mark: id });
            }}
            onMouseOut={(e) => {
              if (chipOf(e) !== null && ((e.relatedTarget as HTMLElement | null)?.closest?.("[data-chip-mark]") ?? null) === null) d({ type: "hoverMark", mark: null });
            }}
          />
        ) : (
          <figure key={i}>
            <img src={at(`/${r.image}`)} alt={r.caption ?? ""} />
            {r.caption !== undefined && <figcaption>{r.caption}</figcaption>}
          </figure>
        ),
      )}
    </div>
  );
}

/** A mark's chip text: its number and name, and the tick it was made at when that is not the message's. */
function chipText(n: number | undefined, mark: Mark | undefined, msg: Pick<MessageEntry, "figure">): string {
  const tick = mark?.tick !== undefined && mark.tick !== msg.figure?.tick ? ` @${mark.tick}` : "";
  return `${n ?? ""} ${chipName(mark?.shape)}${tick}`;
}

// A reply can repeat a point with a new ID and no timestamp. Offer the
// original recording only for a unique coordinate match in earlier messages.
function markOffer(messages: readonly MessageEntry[], id: string | null | undefined, d: D) {
  if (!id) return null;
  const index = messages.findIndex(m => m.marks.some(k => k.id === id));
  const msg = messages[index];
  const clicked = msg?.marks.find(k => k.id === id);
  if (!msg || !clicked || clicked.shape.kind === "image") return null;
  let source = msg;
  let mark = clicked;
  if (msg.by === "agent") {
    const shape = clicked.shape;
    if (shape.kind !== "point") return null;
    const matches = messages.slice(0, index).flatMap(message => message.by !== "person" ? [] :
      message.marks.flatMap(k => k.shape.kind === "point" && k.shape.at[0] === shape.at[0] &&
        k.shape.at[1] === shape.at[1] && (clicked.tick === undefined || k.tick === clicked.tick)
        ? [{ message, mark: k }] : []));
    if (matches.length !== 1) return null;
    source = matches[0]!.message;
    mark = matches[0]!.mark;
  }
  const f = source.figure;
  if (!f || f.tick === undefined || f.replay.tooLarge !== undefined) return null;
  const tick = mark.tick ?? f.tick;
  if (tick > f.tick) return null;
  const start = mark.tick === undefined || tick === f.tick ? { message: source.id } : { message: source.id, mark: mark.id };
  const label = source !== msg ? "Matching point" : mark.tick === undefined ? "Message" : "Mark";
  const approx = f.replay.dropped || tick === 0 || (tick === f.tick && !f.replay.exact);
  return { id: msg.id, button: <button class="figure-tag mark-return" title="Replay recorded inputs on the current drawing and pause" onClick={() => {
    d({ type: "showMark", mark: id, shape: clicked.shape });
    d({ type: "start", start });
  }}>↶ {label} · {approx ? "near " : ""}tick {tick}</button> };
}

function MessageView({ offer, msg, focus, d, numbers, hover, shown, decl }: { offer: JSX.Element | null; msg: MessageEntry; focus: boolean; d: D; numbers: ReadonlyMap<string, number>; hover: string | null; shown: boolean; decl: Record<string, { label?: string; default?: unknown }> | undefined }): JSX.Element {
  const marked = msg.marks.length > 0;
  return (
    <div class={`message by-${msg.by}`} data-message={msg.id} onMouseEnter={marked && focus ? () => d({ type: "hoverMessage", message: msg.id }) : undefined} onMouseLeave={marked && focus ? () => d({ type: "hoverMessage", message: null }) : undefined}>
      <div class="who">
        {/* A message an agent wrote for the person is never shown as the person's own. */}
        {author(msg) === "agent" ? "agent" : author(msg) === "person" ? "you" : <span class="via-tag">studio agent, for you</span>}
        {/* The figure's state when this was sent: click to bring the figure back to it. */}
        {msg.figure !== undefined && (
          <button class="figure-tag" data-figure-tag={msg.id} title={`${describeFigure(msg.figure)}, seed ${msg.figure.seed}. Click to return the figure to this state.`} onClick={(e) => {
            e.stopPropagation();
            d({ type: "start", start: { message: msg.id } });
          }}>
            {describeFigure(msg.figure, { decl, max: 2 }) || "figure state"}
          </button>
        )}
        {marked && focus && (
          <button class={`marks-toggle ${shown ? "on" : ""}`} title={shown ? "Hide this message's marks on the picture" : "Keep this message's marks on the picture"} onClick={(e) => {
            e.stopPropagation();
            d({ type: "toggleMarks", message: msg.id, shown: !shown });
          }}>
            <Eye open={shown} />
          </button>
        )}
        {/* Spoken: the words are a transcript (a model's hearing, its punctuation), not typed. */}
        {msg.speech !== undefined && (
          <span class="spoken-tag" title={`Transcribed by ${msg.speech.stt === "live" ? "the browser's live speech recognition" : msg.speech.stt}; its punctuation, not yours. The live transcript heard: “${msg.speech.live}”`}>
            spoken · transcribed
          </span>
        )}
      </div>
      {msg.by === "agent" ? <AgentBody msg={msg} focus={focus} d={d} numbers={numbers} hover={hover} /> : (
      <div class="body">
        <References marks={msg.marks} numbers={numbers} />
        {msg.parts.map((p, i) => {
          // The person's text keeps its line breaks as typed.
          if ("text" in p) return <span key={i} class="typed">{p.text}</span>;
          if ("mark" in p) {
            const mark = msg.marks.find((k) => k.id === p.mark);
            return (
              <span key={i} role="button" tabIndex={0} onKeyDown={e => { if (!e.repeat && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.currentTarget.click(); } }} class={`chip ${focus ? "lit" : ""} ${hover === p.mark ? "hot" : ""}`} title={mark?.tick === undefined ? mark?.shape.kind : `${mark.shape.kind}, made at tick ${mark.tick}`} onClick={() => mark !== undefined && d({ type: "showMark", mark: p.mark, shape: mark.shape })} onMouseEnter={() => d({ type: "hoverMark", mark: p.mark })} onMouseLeave={() => d({ type: "hoverMark", mark: null })}>
                {chipText(numbers.get(p.mark), mark, msg)}
              </span>
            );
          }
          if ("end" in p) return <span key={i} class="chip span-end" title="the words before this were said while drawing it">/{numbers.get(p.end)}</span>;
          return (
            <figure key={i}>
              <img src={at(`/${p.image}`)} alt={p.caption ?? ""} />
              {p.caption !== undefined && <figcaption>{p.caption}</figcaption>}
            </figure>
          );
        })}
      </div>
      )}
      {offer}
    </div>
  );
}

function References({ marks, numbers }: { marks: readonly Mark[]; numbers: ReadonlyMap<string, number> }): JSX.Element | null {
  const images = marks.flatMap(({ id, shape }) => shape.kind === "image" ? [{ id, src: shape.src }] : []);
  if (!images.length) return null;
  return <div class="references">{images.map(({ id, src }) => (
    <a key={id} href={preview(src)} target="_blank" rel="noopener noreferrer" title="Open full image">
      <img src={preview(src)} alt={"Reference " + numbers.get(id)} />
      <b>{numbers.get(id)}</b>
    </a>
  ))}</div>;
}

// Marks split the composer into inline editors. Blank space belongs to
// the nearest line fragment, even when that fragment wraps or ends in a newline.
function focusLine(box: HTMLElement, x: number, y: number): number | undefined {
  let best: { el: HTMLElement; rect: DOMRect; dx: number; dy: number } | undefined;
  for (const el of box.querySelectorAll<HTMLElement>(".seg-text")) {
    for (const rect of el.getClientRects()) {
      const dx = Math.max(0, rect.left - x, x - rect.right);
      const dy = Math.max(0, rect.top - y, y - rect.bottom);
      if (!best || dy < best.dy || (dy === best.dy && dx < best.dx)) best = { el, rect, dx, dy };
    }
  }
  if (!best) return;
  const { el, rect } = best;
  // Hit-test just inside the text, where the browser can resolve a caret.
  const inset = Math.min(0.5, rect.width / 2);
  const px = Math.max(rect.left + inset, Math.min(x, rect.right - inset));
  const py = rect.top + rect.height / 2;
  const pos = document.caretPositionFromPoint?.(px, py);
  const range = pos ? null : document.caretRangeFromPoint?.(px, py);
  const node = pos?.offsetNode ?? range?.startContainer;
  el.focus();
  if (node && el.contains(node)) {
    getSelection()?.collapse(node, pos?.offset ?? range!.startOffset);
  } else {
    const edge = document.createRange();
    edge.selectNodeContents(el);
    edge.collapse(x <= rect.left);
    getSelection()?.collapse(edge.startContainer, edge.startOffset);
  }
  return Number(el.dataset["segment"]);
}

function Composer({ m, d }: { m: Model; d: D }): JSX.Element {
  const c = m.composer;
  const rec = c.recording;
  const segments = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = segments.current;
    if (rec && el) el.scrollTop = el.scrollHeight;
  }, [rec?.live.final, rec?.live.interim, rec?.state]);
  const numbers = composerMarkNumbers(m, m.work === null ? 0 : markNumbers(conversation(m.work.entries).messages).size);
  // The caret's place goes in the model, so a mark made next lands there (and a replay knows where it went).
  const caretAt = (index: number): void => {
    const caret = liveCaret();
    if (caret?.index !== index) return;
    const { offset } = caret;
    if (c.caret === null || c.caret.index !== index || c.caret.offset !== offset) d({ type: "composeCaret", index, offset });
  };
  return (
    <div class="composer">
      <References marks={c.marks} numbers={numbers} />
      <div class="segments" ref={segments} onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const index = focusLine(e.currentTarget, e.clientX, e.clientY);
        if (index !== undefined) caretAt(index);
      }}>
        {c.segments.map((s: Segment, i) =>
          "text" in s ? (
            <span
              key={`${c.gen}-${i}`}
              class="seg-text"
              data-segment={i}
              contentEditable="plaintext-only"
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files ?? []).filter(f => f.type.startsWith("image/"));
                if (!files.length) return;
                e.preventDefault();
                caretAt(i);
                for (const file of files) paste(file, d);
              }}
              onInput={(e) => {
                d({ type: "composeText", index: i, text: e.currentTarget.textContent ?? "" });
                caretAt(i);
              }}
              onKeyUp={() => caretAt(i)}
              onMouseUp={() => caretAt(i)}
              onFocus={() => caretAt(i)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  d({ type: "send", t: now(), keepFocus: true });
                }
                // One undo for the whole message, text and marks: not the browser's, which knows only this span's text.
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
                  e.preventDefault();
                  d({ type: e.shiftKey ? "redo" : "undo" });
                }
              }}
              onBeforeInput={(e) => {
                const t = (e as InputEvent).inputType;
                if (t === "historyUndo" || t === "historyRedo") {
                  e.preventDefault();
                  d({ type: t === "historyUndo" ? "undo" : "redo" });
                }
              }}
              ref={(el) => {
                // Keep the DOM text in step with the model without fighting the caret while typing.
                if (el !== null && el.textContent !== s.text && document.activeElement !== el) el.textContent = s.text;
              }}
            />
          ) : "end" in s ? (
            <span key={`${c.gen}-${i}`} class="chip lit span-end" title="the words before this were said while drawing it">
              /{numbers.get(s.end)}
            </span>
          ) : (
            <span key={`${c.gen}-${i}`} class={`chip lit ${m.hoverMark === s.mark ? "hot" : ""}`} data-chip={s.mark} onMouseEnter={() => d({ type: "hoverMark", mark: s.mark })} onMouseLeave={() => d({ type: "hoverMark", mark: null })}>
              {numbers.get(s.mark)} {chipName(c.marks.find((k) => k.id === s.mark)?.shape)}
              <button class="x" title="remove" onClick={() => d({ type: "composeRemoveMark", mark: s.mark })}>
                ×
              </button>
            </span>
          ),
        )}
        {rec !== null && (
          <span class="live">
            {rec.state === "transcribing" ? "transcribing… " : ""}
            {rec.live.final} <i>{rec.live.interim}</i>
          </span>
        )}
      </div>
      <div class="actions">
        <span class="hint">{rec?.state === "recording" ? "talk, and paint or point as you go" : "paint, label and point: each goes in your message; send when it is ready"}</span>
        {rec === null ? (
          <button class="mic" title="Talk and point" onClick={() => d({ type: "voiceStart", t: now() })}>
            🎙 talk
          </button>
        ) : rec.state === "recording" ? (
          <>
            <button class="mic on" onClick={() => d({ type: "voiceStop", t: now() })}>
              ■ stop
            </button>
            <button class="link" onClick={() => d({ type: "voiceCancel" })}>
              cancel
            </button>
          </>
        ) : null}
        {/* While talking, send stops the mic and sends once the words are in. */}
        <button class="send" disabled={rec?.sendWhenReady === true} onClick={() => d({ type: "send", t: now() })}>
          {rec?.sendWhenReady === true ? "sending…" : "send"}
        </button>
      </div>
    </div>
  );
}

/** Where the agent changed (a new engine or model): a rule across the conversation, since what came before was another agent's. */
export function AgentBreak({ e }: { e: AgentEntry }): JSX.Element {
  return (
    <div class="agent-break" title={`From here on: ${e.engine}, model ${e.label}`}>
      <span>
        now {e.engine} · {e.label}
      </span>
    </div>
  );
}

function ChatView({ t, d, m, breaks }: { t: Thread | undefined; d: D; m: Model; breaks: AgentEntry[] }): JSX.Element {
  const hover = m.hoverMark;
  if (t === undefined) return <div class="empty">Say what you want to make, or paint and point as you talk. The agent draws only what you describe.</div>;
  const chatNumbers = markNumbers(t.messages);
  const offer = m.past === null ? markOffer(t.messages, m.selectedMark, d) : null;
  const latest = latestExchange(t.messages);
  const decl = m.work?.figure.manifest?.accepts?.params;
  const items = [
    ...t.messages.map((msg) => ({ at: msg.at, el: <MessageView offer={offer?.id === msg.id ? offer.button : null} key={msg.id} msg={msg} focus={true} d={d} numbers={chatNumbers} hover={hover} shown={marksShown(m, msg, latest)} decl={decl} /> })),
    // A break only where it divides the conversation: one before any message says nothing.
    ...breaks.filter((b) => b.at > t.messages[0]!.at).map((b) => ({ at: b.at, el: <AgentBreak key={`agent-${b.at}`} e={b} /> })),
    ...t.states.filter((s) => s.note !== undefined).map((s) => ({ at: s.at, el: <div key={`${s.at}-${s.action}`} class="state-note">{s.by === "agent" ? "agent" : "you"} · {s.action}: {s.note}</div> })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return (
    <section class={`chat state-${t.state}`} data-thread={t.id}>
      {items.map((i) => i.el)}
      {/* Where the agent stands, while it has something to do or a question for you. */}
      {(t.state === "open" || t.state === "working" || t.state === "question") && <div class="chat-state"><span class={`badge ${t.state}`}>{m.work?.agent.networkSince !== undefined && t.state === "working" ? "waiting for network" : STATE_LABEL[t.state]}</span></div>}
    </section>
  );
}

function Conversation({ m, d, entries }: { m: Model; d: D; entries: readonly Entry[] }): JSX.Element {
  // One conversation per drawing: the chat, with any older threads' messages in time order.
  const talk = conversation(entries);
  // The agent's latest progress line, while it is newer than any state change (a done clears it).
  const lastProgress = [...entries].reverse().find((e) => e.type === "progress");
  const lastState = [...entries].reverse().find((e) => e.type === "state");
  const progress = lastProgress !== undefined && (lastState === undefined || lastProgress.at > lastState.at) ? lastProgress : undefined;
  const agent = m.work!.agent;
  const waiting = m.connection === "live" ? agent.networkSince : undefined;
  // The conversation reads from the bottom: it opens on the latest, and follows new messages while you are at the bottom.
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  // Where the page last scrolled it to: a scroll event can arrive after the content grew, and only a move above this is the person's.
  const pinned = useRef(0);
  const count = talk.messages.length + talk.states.length + (progress === undefined ? 0 : 1);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el !== null && atBottom.current) {
      el.scrollTop = el.scrollHeight;
      pinned.current = el.scrollTop;
    }
  }, [count]);
  // Content that grows later (an image loading) keeps the bottom in view too, if that is where you were.
  useEffect(() => {
    const el = scroller.current;
    if (el === null) return;
    const follow = (): void => {
      if (atBottom.current) {
        el.scrollTop = el.scrollHeight;
        pinned.current = el.scrollTop;
      }
    };
    // Whatever grows it (an image loading, a message's HTML), from the first render on.
    const watch = new ResizeObserver(follow);
    if (el.firstElementChild !== null) watch.observe(el.firstElementChild);
    return () => watch.disconnect();
  }, []);
  return (
    <div class="conversation">
      <div class="agent-line">
        <span class={`dot ${waiting !== undefined ? "waiting" : agent.running ? "busy" : ""}`} /> agent: {agent.adapter}
        <ModelMenu agent={agent} choose={(model) => d({ type: "chooseModel", model })} />
        {agent.detail !== undefined && <span class="detail"> · {agent.detail}</span>}
        {waiting !== undefined && <div role="status" class="network-wait">{networkWait(waiting)}</div>}
        {waiting === undefined && progress !== undefined && progress.type === "progress" && <div class="progress">{progress.text}</div>}
      </div>
      <div
        class="threads"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          atBottom.current = near || (atBottom.current && el.scrollTop >= pinned.current - 2);
          if (atBottom.current && !near) {
            el.scrollTop = el.scrollHeight;
            pinned.current = el.scrollTop;
          }
        }}
      >
        <div class="talk">
          <ChatView t={talk.messages.length === 0 ? undefined : talk} d={d} m={m} breaks={entries.filter((e): e is AgentEntry => e.type === "agent")} />
        </div>
      </div>
      {m.past === null && <Composer m={m} d={d} />}
    </div>
  );
}

// --- top bar and history ----------------------------------------------------------

function pastCommit(m: Model): Commit | undefined {
  return m.past === null ? undefined : m.work?.history.find((c) => c.sha === m.past!.sha);
}

function when(iso: string): string {
  const t = new Date(iso);
  return `${t.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${t.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** Over the picture in history: step and scrub through commits. It stays up until back to now. */
function Scrubber({ m, past, d }: { m: Model; past: Past; d: D }): JSX.Element {
  const list = m.work!.history;
  const at = list.findIndex((c) => c.sha === past.sha);
  const c = list[at];
  // The slider runs oldest (left) to newest (right); the list is newest first.
  const pos = list.length - 1 - at;
  return (
    <div class="scrubber" onPointerDown={(e) => e.stopPropagation()}>
      <button title="Older (←)" disabled={at >= list.length - 1} onClick={() => d({ type: "historyStep", delta: 1 })}>
        ◀
      </button>
      <input type="range" min={0} max={Math.max(0, list.length - 1)} value={pos} onInput={(e) => d({ type: "historyAt", sha: list[list.length - 1 - Number(e.currentTarget.value)]!.sha })} />
      <button title="Newer (→)" disabled={at <= 0} onClick={() => d({ type: "historyStep", delta: -1 })}>
        ▶
      </button>
      <span class="commit">
        <span class="n">
          {pos + 1} of {list.length}
        </span>
        {c !== undefined && <span class="at">{when(c.at)}</span>}
        <span class="subject">{c?.subject ?? past.sha.slice(0, 7)}</span>
        {past.figure === undefined && <span class="note">loading the drawing…</span>}
        {past.figure === null && <span class="note">no drawing yet at this point</span>}
        {past.figure?.error !== undefined && <span class="note">the drawing at this point did not build</span>}
      </span>
    </div>
  );
}

function TopBar({ m, d }: { m: Model; d: D }): JSX.Element {
  const w = m.work!;
  return (
    <div class="topbar">
      {/* In a studio: back to its front page (the drawings, and a new one). */}
      {w.studio != null && (
        <a class="studio" href="/" title="All drawings; start a new one">
          {w.studio} /
        </a>
      )}
      <span class="title">{w.info.title}</span>
      <span class="kind">{m.kind?.title}</span>
      {/* The page's link to the server: said only when it is down (it reconnects by itself). */}
      {m.connection === "live" && m.layersShown.render && m.past === null && m.figureRun && m.work?.figure.version && !m.work.figure.error && m.figureRun.version !== m.work.figure.version && (
        <span class="conn" role="status" title="The previous drawing is visible until the new version is ready">Updating drawing…</span>
      )}
      {m.connection !== "live" && <span class={`conn ${m.connection}`} title="The page lost its link to the codapple server (often a restart); it reconnects by itself">{m.connection === "lost" ? "reconnecting to Codapple…" : "connecting…"}</span>}
      {m.past === null ? (
        <button class="history-enter" title="Step back through the work's history (←)" onClick={() => d({ type: "historyStep", delta: 1 })}>
          ⟲ history
        </button>
      ) : (
        <span class="history-state">
          <span class="badge">history</span>
          {/* Before the commit's text, which changes length as you step: the button stays put. */}
          <button class="back-to-now" title="Back to now (Esc)" onClick={() => d({ type: "historyAt", sha: null })}>
            Back to now
          </button>
          <span class="when">{pastCommit(m)?.subject ?? m.past.sha.slice(0, 7)}</span>
        </span>
      )}
      {m.toast !== null && (
        <span class="toast" onClick={() => d({ type: "toast", text: null })}>
          {m.toast}
        </span>
      )}
    </div>
  );
}

export function view(m: Model, d: D): JSX.Element {
  if (m.work === null || m.kind === null) return <div class="loading">connecting… ({m.connection})</div>;
  const entries = m.past?.entries ?? m.work.entries;
  // Marks on the canvas: the composer's, and the focused thread's.
  const shown: Shown[] = [];
  // Numbers run across a thread, and a reply's marks go on from its thread's.
  const focused = conversation(entries);
  const threadNumbers = markNumbers(focused?.messages ?? []);
  const replying = true;
  const composerNumbers = composerMarkNumbers(m, replying ? threadNumbers.size : 0);
  for (const k of m.composer.marks) shown.push({ mark: k, n: composerNumbers.get(k.id) ?? 0, color: MARK_COLOR, sent: false, message: null });
  // Sent messages' marks: the latest exchange, those the person chose to show, and the hovered message's.
  const latest = latestExchange(focused?.messages ?? []);
  for (const msg of focused?.messages ?? []) {
    const hovered = m.hoverMessage === msg.id || msg.marks.some((k) => k.id === m.hoverMark || k.id === m.flashMark);
    if (!hovered && !marksShown(m, msg, latest)) continue;
    for (const k of msg.marks) shown.push({ mark: k, n: threadNumbers.get(k.id) ?? 0, color: msg.by === "agent" ? AGENT_MARK_COLOR : MARK_COLOR, sent: true, message: msg.id });
  }
  return (
    <div class={`app ${m.past !== null ? "in-past" : ""}`} tabIndex={-1}>
      <TopBar m={m} d={d} />
      <div class="main">
        {/* In history the tools rest: what they would change is now, not then. */}
        <div class={m.past !== null ? "resting" : "toolbar-wrap"}>
          <Toolbar m={m} d={d} />
        </div>
        <Stage m={m} d={d} shownMarks={shown} />
        <Conversation m={m} d={d} entries={entries} />
      </div>
    </div>
  );
}
