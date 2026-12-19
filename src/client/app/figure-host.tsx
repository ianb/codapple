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
//
// A figure can start at a state instead of its first image (`start`): a preset
// (a manifest moment) or the state a message was sent on. Dapple mounts it
// live there (`moment`), paused when it has time. Dapple's own transport and
// panel are off: the sidebar's time and preset controls (figure-controls.tsx)
// and parameters (params-panel.tsx) drive the figure through its mount handle,
// which this host publishes as the live figure (live.ts).
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { FigureState } from "../../shared/protocol.js";
import { mountFigure, type MomentRecipe, type MountHandle, type SceneFigure, type MountFigureOptions } from "@ianb/dapple/browser";
import type { Msg, View } from "./model.js";
import { viewParam } from "../../shared/journal.js";
import type { SeenView } from "../../shared/journal.js";
import { at } from "../base.js";
import type { Medium } from "../../shared/work.js";
import { still, stillDensity } from "./figure-still.js";
import { getLive, setFigureInfo, setLive, setPresetKeys } from "./live.js";

/**
 * Where the figure starts: the recipe (a dapple moment), where its recorded inputs are served (null: it has
 * none), and the preset it is, when it is one. `key` names the request, for errors.
 */
export type StartSpec = { key: string; preset: string | null; recipe: MomentRecipe; inputsUrl: string | null; /** Start afresh with the recipe's params and seed, playing, instead of at a moment. */ fresh?: boolean; /** Play on from the moment instead of waiting there. */ play?: boolean };

/** `aware`: it draws the view, mounted at `size` (the stage's "WxH"); `wants`: its module declares `view`, so it should, once the stage has a size. */
/**
 * One dapple figure, in an element of its own. `still`: its drawing as pixels (figure-still.ts), made
 * when its surface had presented `presents` frames, of `view` for a figure that draws the view.
 */
type Fig = { el: HTMLDivElement; mounted: MountHandle | null; scene?: SceneFigure; still: { canvas: HTMLCanvasElement; presents: number; view: SeenView | null } | null };

/**
 * One build of the drawing. A picture is one figure at the work's size. A
 * view-drawing build (`aware`) is two: `under`, the whole work drawn once at
 * its size and zoomed like a picture, and `over`, the stage-sized figure that
 * draws the view, last drawn at `drawn`. While the view moves, `over` is slid
 * and scaled from `drawn` (cheap, briefly soft) with `under` filling what it
 * uncovers; once the view holds still, `over` is told it and draws it sharp.
 * Drawn as SVG, what moves is a still of each: `under` shows its still always,
 * `over` while it slides (a large live SVG costs Chrome tens of ms a moved frame).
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
  /** The view `over` was last asked to draw. */
  asked: SeenView | null;
  /** Counts views `over` has been given; a later one supersedes an earlier one still landing. */
  landing: number;
  stillTimer: ReturnType<typeof setTimeout> | undefined;
  /** Stills that came to nothing since something last changed: a few are tried again, not forever. */
  stillTries: number;
};

const figures = (l: Layer): Fig[] => [l.under, l.over].filter((f): f is Fig => f !== null);
const disposeLayer = (l: Layer): void => {
  clearTimeout(l.timer);
  clearTimeout(l.stillTimer);
  // The time bar and the parameters let go of a figure that is going.
  if (figures(l).some((f) => f.mounted !== null && f.mounted === getLive()?.handle)) setLive(null);
  for (const f of figures(l)) f.mounted?.dispose();
  l.el.remove();
};

/** Two animation frames: time for a figure that has started to put its first frame on screen. */
const painted = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Whether a figure module draws the view itself: it declares a text param `view`. */
export function drawsView(module: unknown): boolean {
  const params = (module as { accepts?: MountHandle["accepts"] } | null)?.accepts?.params;
  return params?.["view"]?.type === "text";
}

/** How long the stage's size must hold still before a view-drawing figure is remounted at it. */
const RESIZE_SETTLE_MS = 250;
/** How long the view must hold still before a view-drawing figure is asked to draw it. */
const VIEW_SETTLE_MS = 180;
/** How long a view-drawing figure must be quiet (no new view, no input) before stills are made of it: its new drawing is on screen first. */
const STILL_QUIET_MS = 60;

export function FigureHost({ figure, start, startGen, history, medium, width, height, view, stage, d }: { figure: FigureState; start: StartSpec | null; startGen: number; history: boolean; medium: Medium; width: number; height: number; view: View; stage: { width: number; height: number } | null; d: (msg: Msg) => void }): JSX.Element {
  const { version, manifest } = figure;
  const ref = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  const [summary, setSummary] = useState("");
  const [loading, setLoading] = useState(false);
  // The drawing on show, and the one being mounted to replace it.
  const shown = useRef<Layer | null>(null);
  const incoming = useRef<Layer | null>(null);
  const seen: SeenView | null = stage === null ? null : { x: -view.x / view.scale, y: -view.y / view.scale, scale: view.scale, width: stage.width, height: stage.height };
  // Read when a figure mounts and on each view change, without making them dependencies of the mount.
  const stageKey = stage === null ? "" : `${stage.width}x${stage.height}`;
  const presets = figure.presets ?? {};
  const latest = useRef({ seen, view, width, height, stageKey, start, presets });
  latest.current = { seen, view, width, height, stageKey, start, presets };
  // The manifest can change under a running figure (a preset added, edited or deleted): the menu follows, the figure stays.
  if (!history) setPresetKeys(presets);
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
    const tx = (dr.x - s.x) * s.scale;
    const ty = (dr.y - s.y) * s.scale;
    // Slid right off the stage it would show nothing, and dapple puts a figure that is off screen to
    // sleep, so it would never draw the view it is asked for: it waits in place instead, unseen.
    const off = tx >= s.width || ty >= s.height || tx + s.width * k <= 0 || ty + s.height * k <= 0;
    over.el.style.visibility = off ? "hidden" : "";
    // Sliding, it shows its still when that is of this drawing; at rest, and for anything newer, the live figure.
    const st = over.still;
    over.el.classList.toggle("still", !off && viewParam(dr) !== viewParam(s) && st !== null && st.view === layer.drawn && st.presents === over.scene?.surface.presents);
    over.el.style.transform = off || (k === 1 && tx === 0 && ty === 0) ? "" : `translate(${tx}px, ${ty}px) scale(${k})`;
    if (!ask) return;
    clearTimeout(layer.timer);
    if (layer.drawn !== null && viewParam(layer.drawn) === viewParam(s)) return;
    layer.timer = setTimeout(() => {
      const now = latest.current.seen;
      if (now === null || over.mounted === null) return;
      // The figure reports the view once it has it (`viewDrawn`): only then does the slide let go.
      layer.asked = now;
      over.mounted.setParam("view", viewParam(now));
    }, VIEW_SETTLE_MS);
  };

  /** One figure's still, made again if its drawing changed since the last. */
  const makeStill = async (layer: Layer, f: Fig, size: { width: number; height: number }, view: SeenView | null): Promise<void> => {
    const surface = f.scene?.surface;
    if (surface === undefined) return;
    const presents = surface.presents;
    if (f.still !== null && f.still.presents === presents && f.still.view === view) return;
    const made = await still(f.el, size, stillDensity(size, f === layer.under));
    if ((shown.current !== layer && incoming.current !== layer) || made === null) return;
    // Drawn again meanwhile: this one is of the past.
    if (surface.presents !== presents || (f === layer.over && layer.drawn !== view)) {
      if (layer.stillTries++ < 4) restill(layer, true);
      return;
    }
    f.still?.canvas.remove();
    f.el.append(made);
    f.still = { canvas: made, presents, view };
    if (f === layer.under) f.el.classList.add("still");
    place(layer, false);
  };

  /** Stills of a view-drawing layer's figures, once it has been quiet for a moment: after it draws a view, and after input. */
  const restill = (layer: Layer, again = false): void => {
    if (!layer.aware) return;
    if (!again) layer.stillTries = 0;
    clearTimeout(layer.stillTimer);
    layer.stillTimer = setTimeout(() => {
      const { seen: s, width, height, stageKey: key } = latest.current;
      if (shown.current !== layer && incoming.current !== layer) return;
      if (layer.under !== null) void makeStill(layer, layer.under, { width, height }, null);
      if (layer.over !== null && s !== null && layer.size === key) void makeStill(layer, layer.over, { width: s.width, height: s.height }, layer.drawn);
    }, STILL_QUIET_MS);
  };

  /**
   * The view figure has been given `param` and is about to draw it. The slide lets go when that frame
   * is presented (`surface.presents` counts them), so both reach the screen together. Guessing the
   * frame instead showed the old drawing unslid when the draw came later: a jump back and forth.
   */
  const viewDrawn = (layer: Layer, param: string): void => {
    const s = latest.current.seen;
    if (layer.drawn !== null && viewParam(layer.drawn) === param) return;
    const [x, y, scale] = param.split(" ").map(Number);
    if (s === null || x === undefined || y === undefined || scale === undefined || !(scale > 0)) return;
    // The view asked for, exactly (the param rounds it), so a view at rest has no leftover slide.
    const view = layer.asked !== null && viewParam(layer.asked) === param ? layer.asked : { ...s, x, y, scale };
    const landing = ++layer.landing;
    const surface = layer.scene?.surface;
    const from = surface?.presents ?? 0;
    const current = (): boolean => layer.landing === landing && (shown.current === layer || incoming.current === layer);
    const land = (): void => {
      layer.drawn = view;
      // A seek replays the views the figure was told then: when the one it drew is not the editor's, it is told again.
      place(layer);
      restill(layer);
    };
    const check = (): void => {
      if (!current()) return;
      if (surface === undefined || surface.presents > from) land();
      else requestAnimationFrame(check);
    };
    // A live SVG shows the frame in a microtask queued by the draw that follows this call: two
    // microtasks from here is after it, and before the browser renders. The GPU presents after
    // its own waits: look again each frame.
    queueMicrotask(() => queueMicrotask(check));
  };

  useEffect(() => {
    const host = ref.current;
    // Before the stage has a size, nothing could be placed: wait for it.
    if (host === null || version === "" || !ready) return;
    // A newer build replaces one still mounting.
    if (incoming.current !== null) disposeLayer(incoming.current);
    const layer: Layer = { el: document.createElement("div"), under: null, over: null, aware: false, wants: false, size: "", drawn: null, timer: undefined, asked: null, landing: 0, stillTimer: undefined, stillTries: 0 };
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
    // Read once: the start this mount was asked for.
    const spec = history || medium === "svg" ? null : latest.current.start;
    const failed = (error: unknown): void => {
      if (!live() && shown.current !== layer) return;
      setLoading(false);
      const starting = spec !== null && !settled;
      settled = true;
      if (live()) {
        disposeLayer(layer);
        incoming.current = null;
        shown.current?.el.classList.remove("stale");
      }
      const message = error instanceof Error ? error.message : String(error);
      // A start the figure cannot take (it changed since) is not a broken drawing: say so, and start afresh.
      // A figure that failed while on show is no longer one to drive or to record the state of.
      if (shown.current === layer) setLive(null);
      if (starting) d({ type: "start", start: null, failed: `Could not start at ${spec.key}: ${message}`, gen: startGen });
      else d({ type: "figureRun", version, ok: false, error: message });
    };
    const swap = (): void => {
      if (settled || !live()) return;
      settled = true;
      const old = shown.current;
      layer.el.classList.remove("incoming");
      shown.current = layer;
      incoming.current = null;
      // Keep the song position through edits of the same drawing. An explicit
      // moment has its own starting tick and takes precedence.
      const previous = old?.over?.mounted;
      const next = layer.over?.mounted;
      if (!history && !spec && previous?.soundtrack && next?.soundtrack && previous.soundtrack.src === next.soundtrack.src) {
        next.soundtrack.volume = previous.soundtrack.volume;
        next.soundtrack.muted = previous.soundtrack.muted;
        next.seek(previous.tick);
        if (!previous.paused) next.setPaused(false);
      }
      if (old !== null) disposeLayer(old);
      setLoading(false);
      setSummary("");
      // The figure the time bar, the parameters and a message's state are of. History is for looking.
      const handle = layer.over?.mounted ?? null;
      setLive(handle === null || history ? null : { handle, version, timed: (handle.accepts?.time ?? "none") !== "none", drawsView: layer.aware, preset: spec?.preset ?? null, startedAt: handle.tick, presetKey: spec?.preset == null ? null : (latest.current.presets[spec.preset] ?? "") });
      reportWake();
      d({ type: "figureRun", version, ok: true });
      // The stage may have changed size, or the view moved, while it mounted.
      if (layer.wants && layer.size !== latest.current.stageKey) setRemount((n) => n + 1);
      else place(layer);
      restill(layer);
    };
    const fig = (): Fig => {
      const el = document.createElement("div");
      el.className = "figure-fig";
      layer.el.append(el);
      return { el, mounted: null, still: null };
    };
    if (medium === "svg") {
      // A static SVG: an image of the work, zoomed like a picture. Nothing in it runs.
      layer.over = fig();
      const img = document.createElement("img");
      img.className = "figure-svg";
      img.alt = "";
      img.draggable = false;
      layer.over.el.append(img);
      place(layer);
      img.src = `${at("/drawing.svg")}?v=${version}`;
      img.decode().then(() => painted()).then(swap).catch(() => failed(new Error("The SVG could not be shown as an image")));
      return;
    }
    // A start's recorded inputs are a file in the work: the mount needs them as data.
    const recorded: Promise<unknown> = spec === null || spec.inputsUrl === null ? Promise.resolve(undefined) : fetch(spec.inputsUrl).then((r) => {
      if (!r.ok) throw new Error("its recorded inputs could not be read");
      return r.json();
    });
    Promise.all([import(/* @vite-ignore */ `${at("/figure.js")}?v=${version}`) as Promise<unknown>, recorded])
      .then(([module, momentInputs]) => {
        if (!live()) return;
        const s = latest.current.seen;
        // The recipe without \`view\`: for a figure that draws the view, the view is the editor's (the model moved it there).
        const { view: _view, ...startParams } = spec?.recipe.params ?? {};
        const startedView = s === null ? "" : viewParam(s);
        const startAt = (params: Record<string, number | boolean | string>): Pick<MountFigureOptions, "moment" | "momentInputs" | "initialParams" | "seed" | "autoplay"> =>
          spec === null ? {} : spec.fresh === true ? { initialParams: params, ...(spec.recipe.seed === undefined ? {} : { seed: spec.recipe.seed }) } : { moment: { ...spec.recipe, params }, ...(momentInputs === undefined ? {} : { momentInputs }), ...(spec.play === true ? { autoplay: true } : {}) };
        const options: MountFigureOptions = {
          module, ...(manifest && { manifest }), onError: failed,
          // The page's own controls drive the figure through its handle.
          transport: false, panel: false, onWakeChange: () => queueMicrotask(reportWake),
          inspect: scene => {
            layer.scene = scene;
            if (layer.over !== null) layer.over.scene = scene;
            // inspect runs before the first draw. Dapple installs the panel
            // and transport only once that draw reaches the surface.
            void scene.surface.drawn.then(painted).then(swap).catch(failed);
          },
          onEvent: event => {
            if (event.type === "button") layer.under?.mounted?.press(event.name);
            // Anything done to the figure leaves the preset it started at (the view it is told is the editor's, not the figure's state).
            const now = getLive();
            // The view it is told is the editor's: only a view other than the one it started at leaves the preset.
            const moved = event.type === "param" && event.name === "view" && layer.aware;
            if (now !== null && now.handle === layer.over?.mounted && event.replayed !== true && (moved ? event.value !== startedView : true)) now.preset = null;
            if (shown.current === layer && event.summary) setSummary(JSON.stringify(event.summary));
            queueMicrotask(reportWake);
            // What it draws may have changed, here and (a mirrored param, a button) in the copy under it.
            restill(layer);
          },
        };
        layer.wants = drawsView(module);
        layer.aware = layer.wants && s !== null;
        layer.el.classList.toggle("draws-view", layer.aware);
        if (!layer.aware) {
          layer.over = fig();
          place(layer);
          layer.over.mounted = mountFigure(layer.over.el, { ...options, ...startAt(spec?.recipe.params ?? {}) });
          return;
        }
        layer.size = `${s!.width}x${s!.height}`;
        layer.drawn = s;
        // Under: the whole work, drawn once; it only shows where the view figure has not drawn yet, and takes no input.
        const under = (layer.under = fig());
        under.el.inert = true;
        const over = (layer.over = fig());
        place(layer, false);
        under.mounted = mountFigure(under.el, { module, ...(manifest && { manifest }), panel: false, autoplay: false, onError: failed, inspect: (scene) => void (under.scene = scene), ...startAt(startParams) });
        // The view figure's canvas is the stage, and it starts at the view on show. The person's
        // param changes on it are passed down, so what shows under it matches.
        const mirrored = new Map<string, unknown>();
        over.mounted = mountFigure(over.el, {
          ...options,
          module: { ...(module as object), size: { width: s!.width, height: s!.height } },
          ...(spec === null ? { initialParams: { view: viewParam(s!) } } : startAt({ ...startParams, view: viewParam(s!) })),
          onParamsChange: (values) => {
            if (typeof values["view"] === "string") viewDrawn(layer, values["view"]);
            for (const [name, value] of Object.entries(values)) {
              if (name === "view" || mirrored.get(name) === value || value === undefined) continue;
              mirrored.set(name, value);
              under.mounted?.setParam(name, value as number | boolean | string);
            }
          },
        });
      })
      .catch(failed);
  }, [version, remount, ready, medium, startGen, history]);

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

  // Nothing is drawn over the figure: its controls and its state are in the sidebar (figure-controls.tsx), which reads this.
  setFigureInfo({ status, summary, busy: loading || !!figure.error });
  useEffect(() => () => setFigureInfo({ status: "", summary: "", busy: false }), []);
  return <div class="figure-host" ref={ref} data-figure-version={version} />;
}
