// The agent's drawing, live: the work's sketch, bundled by the server, run
// by dapple's browser runtime. Remounted whenever the sketch's good build
// changes (`version`, a hash of the bundle). The one stateful piece of the
// view: it owns a dapple figure. What happened is reported as a Msg, so the
// model (and a replay) knows whether the drawing showed.
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { mountSketch } from "@ianb/dapple/browser";
import type { Msg } from "./model.js";
import { at } from "../base.js";

export function SketchHost({ version, width, height, d }: { version: string; width: number; height: number; d: (msg: Msg) => void }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null || version === "") return;
    let dispose: (() => void) | null = null;
    let cancelled = false;
    const failed = (error: unknown): void => {
      if (!cancelled) d({ type: "sketchRun", version, ok: false, error: error instanceof Error ? error.message : String(error) });
    };
    import(/* @vite-ignore */ `${at("/sketch.js")}?v=${version}`)
      .then((module: unknown) => {
        if (cancelled) return;
        el.replaceChildren();
        dispose = mountSketch(el, { module, onError: failed });
        d({ type: "sketchRun", version, ok: true });
      })
      .catch(failed);
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [version]);
  return <div class="sketch-host" ref={ref} data-sketch-version={version} style={{ width: `${width}px`, height: `${height}px` }} />;
}
