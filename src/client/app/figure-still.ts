// A still of a live dapple figure: what its SVG shows now, as pixels in a
// canvas. The page moves a still while the view moves, in place of the live
// SVG: Chrome moves a canvas for nothing, but with a large live SVG on the
// page each moved frame cost it tens of milliseconds (measured on a map of
// 10,000 elements: 117 ms a frame with two live copies, 8 to 13 ms with
// stills). Only a figure drawn as SVG has one; a figure on the GPU is a canvas
// already.

const SVG = "http://www.w3.org/2000/svg";

/**
 * The figure in `el`, `width` by `height` in its own units, as a canvas with
 * `density` pixels per unit. `null`: no still can be made of it (it draws on
 * the GPU, or uses an image file, which an SVG shown as an image cannot load).
 */
export async function still(el: HTMLElement, size: { width: number; height: number }, density: number): Promise<HTMLCanvasElement | null> {
  const layers = [...el.querySelectorAll<SVGSVGElement>(".dapple-svg > svg")];
  if (layers.length === 0) return null;
  const root = document.createElementNS(SVG, "svg");
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  root.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  // The layers are one drawing, stacked: the first holds the definitions the others use.
  for (const layer of layers) {
    // After a pan dapple leaves a layer's own camera where it was for a moment and moves the layer by a
    // CSS transform about the figure's corner (in CSS pixels, here the drawing's units): the same, as a group.
    const moved = layer.style.transform;
    const into = moved === "" ? root : root.appendChild(document.createElementNS(SVG, "g"));
    if (moved !== "") into.setAttribute("transform", moved);
    for (const child of layer.childNodes) (child.nodeName === "defs" ? root : into).append(child.cloneNode(true));
  }
  for (const image of root.querySelectorAll("image, feImage")) {
    if (!(image.getAttribute("href") ?? image.getAttribute("xlink:href") ?? "").startsWith("data:")) return null;
  }
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.className = "figure-still";
    canvas.width = Math.round(size.width * density);
    canvas.height = Math.round(size.height * density);
    const context = canvas.getContext("2d");
    if (context === null) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Pixels per unit for a still of a `width` by `height` figure, within 8 million pixels: the screen's
 * for a figure shown at its size, 2 for one that is `zoomed` like a picture.
 */
export function stillDensity(size: { width: number; height: number }, zoomed: boolean): number {
  return Math.min(zoomed ? 2 : Math.min(2, Math.max(1, window.devicePixelRatio)), Math.sqrt(8e6 / Math.max(1, size.width * size.height)));
}
