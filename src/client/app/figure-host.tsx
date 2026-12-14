// The agent's drawing, live: the work's figure, bundled by the server, run
// by dapple's browser runtime. When the figure's good build changes
// (`version`, a hash of the bundle), the new one mounts hidden in a layer of
// its own while the old one stays up, greyed; once the new one has drawn, it
// is swapped in and the old one is disposed. A new build that fails leaves the
// old drawing up. The one stateful piece of the view: it owns dapple figures.
// What happened is reported as a Msg, so the model (and a replay) knows
// whether the drawing showed.
//
// Two ways to show a drawing. Most are drawn once at the work's size and the
// page zooms the picture. A drawing that declares a text param `view` draws
// the view itself: its canvas is the stage, it is told "x y scale" (the work
// point at the stage's top left, screen pixels per work unit) whenever the
// view moves, and so it can draw more detail closer in. A change in the
// stage's size remounts it at the new size, once the size settles. An SVG
// drawing (medium "svg") is an image of the work, zoomed like a picture.
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { FigureState, Recording } from "../../shared/protocol.js";
import { mountFigure, type MountHandle, type SceneFigure, type FigureAttachment, type MountFigureOptions } from "@ianb/dapple/browser";
import type { Msg, View } from "./model.js";
import { viewParam } from "../../shared/journal.js";
import type { SeenView } from "../../shared/journal.js";
import { at } from "../base.js";
import type { Medium } from "../../shared/work.js";

/** `aware`: it draws the view, mounted at `size` (the stage's "WxH"); `wants`: its module declares `view`, so it should, once the stage has a size. */
/** One dapple figure, in an element of its own. */
type Fig = { el: HTMLDivElement; mounted: MountHandle | null };

/**
 * One build of the drawing. A picture is one figure at the work's size. A
 * view-drawing build (`aware`) is two: `under`, the whole work drawn once at
 * its size and zoomed like a picture, and `over`, the stage-sized figure that
 * draws the view, last drawn at `drawn`. While the view moves, `over` is slid
 * and scaled from `drawn` (cheap, briefly soft) with `under` filling what it
 * uncovers; once the view holds still, `over` is told it and draws it sharp.
 * `wants`: the module declares `view`; `size`: the stage's "WxH" `over` was made at.
 */
type Layer = {
  el: HTMLDivElement;
  scene?: SceneFigure;
  under: Fig | null;
  over: Fig | null;
  aware: boolean;
  wants: boolean;
  size: string;
  drawn: SeenView | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts requests to draw a view; a later one supersedes an earlier one still landing. */
  asked: number;
};

const figures = (l: Layer): Fig[] => [l.under, l.over].filter((f): f is Fig => f !== null);
const disposeLayer = (l: Layer): void => {
  clearTimeout(l.timer);
  for (const f of figures(l)) f.mounted?.dispose();
  l.el.remove();
};

/** Two animation frames: time for a figure that has started to put its first frame on screen. */
const painted = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()));

/** Whether a figure module draws the view itself: it declares a text param `view`. */
export function drawsView(module: unknown): boolean {
  const params = (module as { accepts?: MountHandle["accepts"] } | null)?.accepts?.params;
  return params?.["view"]?.type === "text";
}

/** How long the stage's size must hold still before a view-drawing figure is remounted at it. */
const RESIZE_SETTLE_MS = 250;
/** How long the view must hold still before a view-drawing figure is asked to draw it. */
const VIEW_SETTLE_MS = 180;

export function FigureHost({ figure, moment, history, medium, width, height, view, stage, d }: { figure: FigureState; moment: string | null; history: boolean; medium: Medium; width: number; height: number; view: View; stage: { width: number; height: number } | null; d: (msg: Msg) => void }): JSX.Element {
  const { version, manifest } = figure;
  const ref = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  const [summary, setSummary] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  // The drawing on show, and the one being mounted to replace it.
  const shown = useRef<Layer | null>(null);
  const incoming = useRef<Layer | null>(null);
  const seen: SeenView | null = stage === null ? null : { x: -view.x / view.scale, y: -view.y / view.scale, scale: view.scale, width: stage.width, height: stage.height };
  // Read when a figure mounts and on each view change, without making them dependencies of the mount.
  const stageKey = stage === null ? "" : `${stage.width}x${stage.height}`;
  const latest = useRef({ seen, view, width, height, stageKey });
  latest.current = { seen, view, width, height, stageKey };
  // A figure that draws the view is mounted again when the stage's size changes and settles
  // (at once when it had no size to draw at); `remount` counts those.
  const [remount, setRemount] = useState(0);
  const ready = stageKey !== "";
  useEffect(() => {
    const l = shown.current;
    if (l === null || !l.wants || stageKey === "" || l.size === stageKey) return;
    const timer = setTimeout(() => setRemount((n) => n + 1), l.aware ? RESIZE_SETTLE_MS : 0);
    return () => clearTimeout(timer);
  }, [stageKey, remount, version]);

  /** Put a layer's figures where the view says, and for a view-drawing one, ask for the view once it holds still. */
  const place = (layer: Layer, ask = true): void => {
    const { seen: s, view: v, width: w, height: h } = latest.current;
    // Past the work's edges is the stage's own background, as for any drawing.
    const host = ref.current;
    if (host !== null && s !== null) {
      const left = Math.max(0, v.x);
      const top = Math.max(0, v.y);
      const right = Math.max(0, s.width - (v.x + w * v.scale));
      const bottom = Math.max(0, s.height - (v.y + h * v.scale));
      host.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
    }
    const picture = layer.aware ? layer.under : layer.over;
    if (picture !== null) {
      picture.el.style.width = `${w}px`;
      picture.el.style.height = `${h}px`;
      picture.el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    }
    if (!layer.aware || layer.over === null || s === null) return;
    const over = layer.over;
    over.el.style.width = `${s.width}px`;
    over.el.style.height = `${s.height}px`;
    // From the view it last drew to the view now: a canvas pixel c shows work point c / ds + dx,
    // which belongs at (c / ds + dx - x) * scale on screen.
    const dr = layer.drawn ?? s;
    const k = s.scale / dr.scale;
    over.el.style.transform = k === 1 && dr.x === s.x && dr.y === s.y ? "" : `translate(${(dr.x - s.x) * s.scale}px, ${(dr.y - s.y) * s.scale}px) scale(${k})`;
    if (!ask) return;
    clearTimeout(layer.timer);
    if (layer.drawn !== null && viewParam(layer.drawn) === viewParam(s)) return;
    layer.timer = setTimeout(() => {
      const now = latest.current.seen;
      if (now === null || over.mounted === null) return;
      const asked = ++layer.asked;
      over.mounted.setParam("view", viewParam(now));
      // The figure applies it on its next frame; from then on its canvas shows `now`.
      void frame().then(() => {
        if (layer.asked !== asked) return;
        layer.drawn = now;
        place(layer, false);
      });
    }, VIEW_SETTLE_MS);
  };

  useEffect(() => {
    const host = ref.current;
    // Before the stage has a size, nothing could be placed: wait for it.
    if (host === null || version === "" || !ready) return;
    // A newer build replaces one still mounting.
    if (incoming.current !== null) disposeLayer(incoming.current);
    const layer: Layer = { el: document.createElement("div"), under: null, over: null, aware: false, wants: false, size: "", drawn: null, timer: undefined, asked: 0 };
    layer.el.className = "figure-layer incoming";
    host.append(layer.el);
    incoming.current = layer;
    shown.current?.el.classList.add("stale");
    let settled = false;
    setLoading(true);
    const reportWake = () => {
      if (shown.current !== layer) return;
      const handle = layer.over?.mounted;
      if (!handle || handle.accepts?.time === "none") return setStatus("");
      setStatus(handle.atRest ? "At rest" : handle.asleepUntil !== undefined ? "Asleep until tick " + handle.asleepUntil : "");
    };
    const live = (): boolean => incoming.current === layer;
    const failed = (error: unknown): void => {
      if (!live() && shown.current !== layer) return;
      setLoading(false);
      settled = true;
      if (live()) {
        disposeLayer(layer);
        incoming.current = null;
        shown.current?.el.classList.remove("stale");
      }
      d({ type: "figureRun", version, ok: false, error: error instanceof Error ? error.message : String(error) });
    };
    const swap = (): void => {
      if (settled || !live()) return;
      settled = true;
      const old = shown.current;
      layer.el.classList.remove("incoming");
      shown.current = layer;
      incoming.current = null;
      if (old !== null) disposeLayer(old);
      setLoading(false);
      setSummary("");
      // Dapple builds its transport and panel beside the stage. Keep them
      // at screen scale, outside the transformed and clipped sheet.
      dock.current?.replaceChildren(...layer.el.querySelectorAll(".figure-fig:last-child .dapple-figure > :not(.dapple-stage)"));
      reportWake();
      d({ type: "figureRun", version, ok: true, ...(moment && { moment }) });
      // The stage may have changed size, or the view moved, while it mounted.
      if (layer.wants && layer.size !== latest.current.stageKey) setRemount((n) => n + 1);
      else place(layer);
    };
    const fig = (): Fig => {
      const el = document.createElement("div");
      el.className = "figure-fig";
      layer.el.append(el);
      return { el, mounted: null };
    };
    if (medium === "svg" || moment !== null) {
      // A static SVG: an image of the work, zoomed like a picture. Nothing in it runs.
      layer.over = fig();
      const img = document.createElement("img");
      img.className = "figure-svg";
      img.alt = moment === null ? "" : "Snapshot of " + moment;
      img.draggable = false;
      layer.over.el.append(img);
      place(layer);
      img.src = moment === null ? `${at("/drawing.svg")}?v=${version}` : `${at("/moment.png")}?v=${version}&name=${encodeURIComponent(moment)}`;
      img.decode().then(() => painted()).then(swap).catch(() => failed(new Error(moment === null
        ? "The SVG could not be shown as an image" : "Could not replay " + moment + ". Check codapple render --moment " + JSON.stringify(moment))));
      return;
    }
    import(/* @vite-ignore */ `${at("/figure.js")}?v=${version}`)
      .then((module: unknown) => {
        if (!live()) return;
        const s = latest.current.seen;
        const options: MountFigureOptions = {
          module, ...(manifest && { manifest }), onError: failed,
          transport: true, onWakeChange: () => queueMicrotask(reportWake),
          inspect: scene => {
            layer.scene = scene;
            // inspect runs before the first draw. Dapple installs the panel
            // and transport only once that draw reaches the surface.
            void scene.surface.drawn.then(painted).then(swap).catch(failed);
          },
          onEvent: event => {
            if (event.type === "button") layer.under?.mounted?.press(event.name);
            if (shown.current === layer && event.summary) setSummary(JSON.stringify(event.summary));
            queueMicrotask(reportWake);
          },
        };
        layer.wants = drawsView(module);
        layer.aware = layer.wants && s !== null;
        layer.el.classList.toggle("draws-view", layer.aware);
        if (!layer.aware) {
          layer.over = fig();
          place(layer);
          layer.over.mounted = mountFigure(layer.over.el, options);
          return;
        }
        layer.size = `${s!.width}x${s!.height}`;
        layer.drawn = s;
        // Under: the whole work, drawn once; it only shows where the view figure has not drawn yet, and takes no input.
        const under = (layer.under = fig());
        under.el.inert = true;
        const over = (layer.over = fig());
        place(layer, false);
        under.mounted = mountFigure(under.el, { module, ...(manifest && { manifest }), panel: false, autoplay: false, onError: failed });
        // The view figure's canvas is the stage, and it starts at the view on show. The person's
        // param changes on it are passed down, so what shows under it matches.
        const mirrored = new Map<string, unknown>();
        over.mounted = mountFigure(over.el, {
          ...options,
          module: { ...(module as object), size: { width: s!.width, height: s!.height } },
          initialParams: { view: viewParam(s!) },
          onParamsChange: (values) => {
            for (const [name, value] of Object.entries(values)) {
              if (name === "view" || mirrored.get(name) === value || value === undefined) continue;
              mirrored.set(name, value);
              under.mounted?.setParam(name, value as number | boolean | string);
            }
          },
        });
      })
      .catch(failed);
  }, [version, remount, ready, medium, moment, history]);

  // Each move of the view: every layer follows it.
  useEffect(() => {
    for (const l of [shown.current, incoming.current]) if (l !== null) place(l);
  }, [view.x, view.y, view.scale, stageKey, width, height]);

  // Leaving the page (or the work): every figure goes.
  useEffect(
    () => () => {
      for (const l of [shown.current, incoming.current]) if (l !== null) disposeLayer(l);
      shown.current = null;
      incoming.current = null;
    },
    [],
  );

  const keep = async () => {
    const scene = shown.current?.scene;
    if (!scene) return;
    const runtime: FigureAttachment["runtime"] = scene.runtime;
    // Read the count and the recorder together, before asking for a name.
    const recording: Recording = {
      version, name: "", seed: runtime.seed, completedTicks: scene.completedTicks(), inputs: JSON.parse(runtime.inputsJSON()),
    };
    const name = window.prompt("Name this moment")?.trim();
    if (!name) return;
    setSaving(true);
    try {
      const response = await fetch(at("/api/moment"), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...recording, name }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      setNotice("Kept “" + name + "”");
    } catch (error) {
      setNotice(String(error));
    } finally {
      setSaving(false);
    }
  };
  const accepts = manifest?.accepts;
  const names = Object.keys(manifest?.moments ?? {});
  const cues = [
    accepts?.pointer?.join(", "),
    accepts?.keys && ("keys: " + (accepts.keys === "all" ? "all" : accepts.keys.join(", "))),
    accepts?.wheel && "wheel", accepts?.pinch && "pinch",
  ].filter(Boolean).join(" · ");
  return <>
    <div class="figure-host" ref={ref} data-figure-version={version} />
    {manifest && !history && <div class="figure-controls">
      {names.length > 0 && <select aria-label="Moment" value={moment ?? ""} onChange={e => d({ type: "moment", name: e.currentTarget.value || null })}>
        <option value="">Live figure</option>
        {names.map(name => <option key={name} value={name}>{name}{name === manifest.preview ? " (preview)" : ""}</option>)}
      </select>}
      {moment !== null ? <span>{loading ? "Replaying…" : "Snapshot"}</span> : <>
        {cues && <span title="Use the hand tool to interact">{cues}</span>}
        {status && <span role="status">{status}</span>}
        {!drawsView(manifest) && <button disabled={loading || saving || !!figure.error} onClick={() => void keep()}>Keep moment</button>}
        {summary && <output title={summary}>{summary}</output>}
      </>}
      <div ref={dock} hidden={moment !== null} />
      {notice && <button title="Dismiss" onClick={() => setNotice("")}>{notice} ×</button>}
    </div>}
  </>;
}
