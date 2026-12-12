// The agent's drawing, live: the work's sketch, bundled by the server, run
// by dapple's browser runtime. When the sketch's good build changes
// (`version`, a hash of the bundle), the new one mounts hidden in a layer of
// its own while the old one stays up, greyed; once the new one has drawn, it
// is swapped in and the old one is disposed. A new build that fails leaves the
// old drawing up. The one stateful piece of the view: it owns dapple figures.
// What happened is reported as a Msg, so the model (and a replay) knows
// whether the drawing showed.
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { mountSketch } from "@ianb/dapple/browser";
import type { Msg } from "./model.js";
import { at } from "../base.js";

type Layer = { el: HTMLDivElement; dispose: (() => void) | null };

/** Two animation frames: time for a figure that has started to put its first frame on screen. */
const painted = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

export function SketchHost({ version, width, height, d }: { version: string; width: number; height: number; d: (msg: Msg) => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  // The drawing on show, and the one being mounted to replace it.
  const shown = useRef<Layer | null>(null);
  const incoming = useRef<Layer | null>(null);

  useEffect(() => {
    const host = ref.current;
    if (host === null || version === "") return;
    // A newer build replaces one still mounting.
    if (incoming.current !== null) {
      incoming.current.dispose?.();
      incoming.current.el.remove();
    }
    const layer: Layer = { el: document.createElement("div"), dispose: null };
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
        layer.dispose?.();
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
        old.dispose?.();
        old.el.remove();
      }
      d({ type: "sketchRun", version, ok: true });
    };
    import(/* @vite-ignore */ `${at("/sketch.js")}?v=${version}`)
      .then((module: unknown) => {
        if (!live()) return;
        layer.dispose = mountSketch(layer.el, { module, onError: failed, inspect: () => void painted().then(swap) });
      })
      .catch(failed);
  }, [version]);

  // Leaving the page (or the work): every figure goes.
  useEffect(
    () => () => {
      for (const l of [shown.current, incoming.current]) l?.dispose?.();
      shown.current = null;
      incoming.current = null;
    },
    [],
  );

  return <div class="sketch-host" ref={ref} data-sketch-version={version} style={{ width: `${width}px`, height: `${height}px` }} />;
}
