// The agent's drawing, live: the work's sketch, bundled by the server, run
// by dapple's browser runtime. Remounted whenever the sketch is rebuilt
// (`version`). The one stateful piece of the view: it owns a dapple figure.
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { mountSketch } from "@ianb/dapple/browser";

export function SketchHost({ version, width, height }: { version: number; width: number; height: number }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    let dispose: (() => void) | null = null;
    let cancelled = false;
    import(/* @vite-ignore */ `/sketch.js?v=${version}`)
      .then((module: unknown) => {
        if (cancelled) return;
        el.replaceChildren();
        dispose = mountSketch(el, {
          module,
          onError: (error) => console.error(`sketch: ${error instanceof Error ? error.message : String(error)}`),
        });
        console.log(`sketch ${version} mounted`);
      })
      .catch((error: unknown) => console.error(`sketch ${version} failed to load: ${String(error)}`));
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [version]);
  return <div class="sketch-host" ref={ref} data-sketch-version={version} style={{ width: `${width}px`, height: `${height}px` }} />;
}
