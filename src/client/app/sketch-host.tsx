// The agent's drawing, live: the work's sketch, bundled by the server, run
// by dapple's browser runtime. When the sketch's good build changes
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
// stage's size remounts it at the new size, once the size settles.
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { mountSketch } from "@ianb/dapple/browser";
import type { Msg, View } from "./model.js";
import { viewParam } from "../../shared/journal.js";
import type { SeenView } from "../../shared/journal.js";
import { at } from "../base.js";

/** `aware`: it draws the view, mounted at `size` (the stage's "WxH"); `wants`: its module declares `view`, so it should, once the stage has a size. */
type Layer = { el: HTMLDivElement; mounted: ReturnType<typeof mountSketch> | null; aware: boolean; wants: boolean; size: string };

/** Two animation frames: time for a figure that has started to put its first frame on screen. */
const painted = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Whether a sketch module draws the view itself: it declares a text param `view`. */
export function drawsView(module: unknown): boolean {
  const params = (module as { params?: Record<string, { type?: string } | undefined> } | null)?.params;
  return params?.["view"]?.type === "text";
}

/** How long the stage's size must hold still before a view-drawing figure is remounted at it. */
const RESIZE_SETTLE_MS = 250;

export function SketchHost({ version, width, height, view, stage, d }: { version: string; width: number; height: number; view: View; stage: { width: number; height: number } | null; d: (msg: Msg) => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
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

  /** Put a layer where the view says: a picture of the work, moved and scaled; or a view-drawing figure, told the view and clipped to the work. */
  const place = (layer: Layer): void => {
    const { seen: s, view: v, width: w, height: h } = latest.current;
    const style = layer.el.style;
    if (!layer.aware) {
      style.width = `${w}px`;
      style.height = `${h}px`;
      style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
      style.clipPath = "";
      return;
    }
    if (s === null) return;
    // Past the work's edges is the stage's own background, as for any drawing.
    const left = Math.max(0, v.x);
    const top = Math.max(0, v.y);
    const right = Math.max(0, s.width - (v.x + w * v.scale));
    const bottom = Math.max(0, s.height - (v.y + h * v.scale));
    style.width = `${s.width}px`;
    style.height = `${s.height}px`;
    style.transform = "";
    style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
    layer.mounted?.setParam("view", viewParam(s));
  };

  useEffect(() => {
    const host = ref.current;
    // Before the stage has a size, nothing could be placed: wait for it.
    if (host === null || version === "" || !ready) return;
    // A newer build replaces one still mounting.
    if (incoming.current !== null) {
      incoming.current.mounted?.dispose();
      incoming.current.el.remove();
    }
    const layer: Layer = { el: document.createElement("div"), mounted: null, aware: false, wants: false, size: "" };
    layer.el.className = "sketch-layer incoming";
    host.append(layer.el);
    incoming.current = layer;
    shown.current?.el.classList.add("stale");
    let settled = false;
    const live = (): boolean => incoming.current === layer;
    const failed = (error: unknown): void => {
      if (settled) return;
      settled = true;
      if (live()) {
        layer.mounted?.dispose();
        layer.el.remove();
        incoming.current = null;
        shown.current?.el.classList.remove("stale");
      }
      d({ type: "sketchRun", version, ok: false, error: error instanceof Error ? error.message : String(error) });
    };
    const swap = (): void => {
      if (settled || !live()) return;
      settled = true;
      const old = shown.current;
      layer.el.classList.remove("incoming");
      shown.current = layer;
      incoming.current = null;
      if (old !== null) {
        old.mounted?.dispose();
        old.el.remove();
      }
      d({ type: "sketchRun", version, ok: true });
      // The stage may have changed size while it mounted.
      if (layer.wants && layer.size !== latest.current.stageKey) setRemount((n) => n + 1);
    };
    import(/* @vite-ignore */ `${at("/sketch.js")}?v=${version}`)
      .then((module: unknown) => {
        if (!live()) return;
        const s = latest.current.seen;
        layer.wants = drawsView(module);
        layer.aware = layer.wants && s !== null;
        layer.size = layer.aware ? `${s!.width}x${s!.height}` : "";
        layer.el.classList.toggle("draws-view", layer.aware);
        // A view-drawing figure's canvas is the stage, and it starts at the view on show.
        const mod = layer.aware ? { ...(module as object), canvas: { width: s!.width, height: s!.height } } : module;
        layer.mounted = mountSketch(layer.el, { module: mod, onError: failed, inspect: () => void painted().then(swap), ...(layer.aware ? { initialParams: { view: viewParam(s!) } } : {}) });
        place(layer);
      })
      .catch(failed);
  }, [version, remount, ready]);

  // Each move of the view: every layer follows it.
  useEffect(() => {
    for (const l of [shown.current, incoming.current]) if (l !== null) place(l);
  }, [view.x, view.y, view.scale, stageKey, width, height]);

  // Leaving the page (or the work): every figure goes.
  useEffect(
    () => () => {
      for (const l of [shown.current, incoming.current]) l?.mounted?.dispose();
      shown.current = null;
      incoming.current = null;
    },
    [],
  );

  return <div class="sketch-host" ref={ref} data-sketch-version={version} />;
}
