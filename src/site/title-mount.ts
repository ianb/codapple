// The browser side of the site's title (src/site/title/figure.ts): mount the
// figure over its still image. Without WebGPU, or if the figure fails, the
// still stays.
import { mountFigure } from "@ianb/dapple/browser";
import manifest from "./title/dapple.json" with { type: "json" };
import * as figure from "./title/figure.js";

const host = document.getElementById("title-figure");
if (host !== null && "gpu" in navigator) {
  try {
    const mounted = mountFigure(host, {
      module: figure,
      manifest,
      inspect: (f) => {
        void f.surface.drawn.then(() => {
          if (f.surface.state !== "failed" && f.surface.state !== "destroyed") document.body.classList.add("title-drawn");
        });
      },
      onError: (e) => {
        console.error(e);
        document.body.classList.remove("title-drawn");
      },
    });
    addEventListener("pagehide", () => mounted.dispose());
  } catch (e) {
    console.error(e);
  }
}
