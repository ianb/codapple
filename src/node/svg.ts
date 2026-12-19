// The SVG medium: a drawing that is one static SVG file, drawing.svg. The page
// shows it as an image (so nothing in it runs), the agent edits the file, and
// `codapple render` rasterizes it in headless Chrome, the engine that shows
// it on the page, with a thread's marks over it when asked.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { XMLValidator } from "fast-xml-parser";
import type { Kind } from "../shared/kinds.js";
import type { Mark, SeenView, Shape, Vec2 } from "../shared/journal.js";
import { onScreen } from "./overlay.js";

/** What is wrong with an SVG drawing, or null: it must be well-formed XML with an <svg> root, and self-contained. */
export function svgProblem(text: string): string | null {
  const valid = XMLValidator.validate(text, { allowBooleanAttributes: true });
  if (valid !== true) return `drawing.svg is not well-formed XML: line ${valid.err.line}, column ${valid.err.col}: ${valid.err.msg}`;
  const root = /<([A-Za-z][\w:.-]*)[\s>/]/.exec(text.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, ""));
  if (root === null || root[1] !== "svg") return `drawing.svg's root element must be <svg>, not <${root?.[1] ?? "nothing"}>`;
  if (/<script[\s>]/i.test(text)) return "drawing.svg has a <script>: the page shows the drawing as an image, so scripts never run; take it out";
  if (/(?:href|src)\s*=\s*["'](?:https?:|\/\/)/i.test(text)) return "drawing.svg refers to a file on the web: an image cannot load one; draw it in the SVG, or embed it as a data: URL";
  return null;
}

/** The root <svg> start tag: where it is and its text. */
function rootTag(text: string): { start: number; end: number; tag: string } {
  const m = /<svg[\s>]/.exec(text);
  if (m === null) throw new Error("no <svg> element");
  const end = text.indexOf(">", m.index);
  return { start: m.index, end: end + 1, tag: text.slice(m.index, end + 1) };
}

/** Set (or add) an attribute in a start tag. */
function withAttr(tag: string, name: string, value: string): string {
  const re = new RegExp(`(\\s${name}\\s*=\\s*)(["'])[^"']*\\2`);
  if (re.test(tag)) return tag.replace(re, `$1"${value}"`);
  return tag.replace(/^<svg/, `<svg ${name}="${value}"`);
}

/**
 * The drawing at a new size: the root's width, height and viewBox, so one
 * unit stays one pixel of the work and marks keep their places. What was
 * drawn stays where it was; the agent moves it if the picture should grow up or left.
 */
export function resizeSvg(text: string, width: number, height: number): string {
  const { start, end, tag } = rootTag(text);
  let t = withAttr(tag, "width", String(width));
  t = withAttr(t, "height", String(height));
  t = withAttr(t, "viewBox", `0 0 ${width} ${height}`);
  return text.slice(0, start) + t + text.slice(end);
}

/** A new SVG drawing: the work's size in work units, its kind's base color, and a note on how it is made. */
export function svgStarter(kind: Kind, width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <!-- A ${kind.title.toLowerCase()} as one static SVG: one unit is one pixel of the work, from the top left. -->
  <rect width="${width}" height="${height}" fill="${kind.base.color}"/>
</svg>
`;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pts = (points: readonly Vec2[]): string => points.map(([x, y]) => `${x},${y}`).join(" ");

function badge(at: Vec2, n: number, color: string): string {
  return `<circle cx="${at[0]}" cy="${at[1]}" r="11" fill="${color}" stroke="#fff" stroke-width="2"/><text x="${at[0]}" y="${at[1]}" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">${n}</text>`;
}

/** One mark as SVG, in the coordinates it is given in, numbered and colored as the page shows it. */
function markSvg(shape: Shape, n: number, color: string, layerColors: Record<string, string>): string {
  const line = `stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"`;
  switch (shape.kind) {
    case "image": return "";
    case "point":
      return badge(shape.at, n, color);
    case "path":
      return `<polyline points="${pts(shape.points)}" ${line}/>${badge(shape.points[0]!, n, color)}`;
    case "area":
      return `<polygon points="${pts(shape.points)}" fill="${color}26" stroke="${color}" stroke-width="3" stroke-linejoin="round"/>${badge(shape.points[0]!, n, color)}`;
    case "paint": {
      const at = shape.points[0]!;
      const fill = `${layerColors[shape.layer] ?? color}b3`;
      const brush =
        shape.points.length < 2
          ? shape.erase === true
            ? `<circle cx="${at[0]}" cy="${at[1]}" r="${shape.size / 2}" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="6 4"/>`
            : `<circle cx="${at[0]}" cy="${at[1]}" r="${shape.size / 2}" fill="${fill}" stroke="${color}" stroke-width="1.5"/>`
          : shape.erase === true
            ? `<polyline points="${pts(shape.points)}" ${line} stroke-dasharray="6 4"/>`
            : `<polyline points="${pts(shape.points)}" fill="none" stroke="${fill}" stroke-width="${shape.size}" stroke-linecap="round" stroke-linejoin="round"/>`;
      return brush + badge(at, n, color);
    }
    case "label":
      return `${badge(shape.at, n, color)}<text x="${shape.at[0] + 16}" y="${shape.at[1]}" font-family="system-ui, sans-serif" font-size="15" font-weight="700" fill="${color}" stroke="#fff" stroke-width="4" paint-order="stroke" dominant-baseline="central">${esc(shape.text)}</text>`;
    case "arrow": {
      const [x1, y1] = shape.from;
      const [x2, y2] = shape.to;
      const a = Math.atan2(y2 - y1, x2 - x1);
      const head: Vec2[] = [[x2, y2], [x2 - 16 * Math.cos(a - 0.4), y2 - 16 * Math.sin(a - 0.4)], [x2 - 16 * Math.cos(a + 0.4), y2 - 16 * Math.sin(a + 0.4)]];
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${line}/><polygon points="${pts(head)}" fill="${color}"/>${badge(shape.from, n, color)}`;
    }
  }
}

/** Where a render looks: the whole work at its size, or a view of it. */
function frameOf(width: number, height: number, view: SeenView | undefined): SeenView {
  return view ?? { x: 0, y: 0, scale: 1, width, height };
}

export type RasterSpec = { svg: string; out: string; work: { width: number; height: number }; view: SeenView; marks: string };

/**
 * Render an SVG drawing to a PNG, as the page shows it: the whole work, or
 * `view`'s window of it, with marks over it if given. Runs headless Chrome in a
 * child process (`codapple raster`), so it can be called from synchronous code.
 */
export function renderSvg(a: { file: string; out: string; work: { width: number; height: number }; view?: SeenView; marks?: { mark: Mark; n: number; color: string }[]; kind: Kind; bin: string }): { ok: boolean; output: string } {
  const text = readFileSync(a.file, "utf8");
  const problem = svgProblem(text);
  if (problem !== null) return { ok: false, output: problem };
  const view = frameOf(a.work.width, a.work.height, a.view);
  const colors = Object.fromEntries(a.kind.layers.map((l) => [l.id, l.color]));
  const marks = (a.marks ?? []).map((s) => markSvg(onScreen(s.mark.shape, view), s.n, s.color, colors)).join("");
  const spec: RasterSpec = { svg: text, out: a.out, work: a.work, view, marks };
  const specFile = `${a.out}.json`;
  writeFileSync(specFile, JSON.stringify(spec));
  const run = spawnSync(process.execPath, [a.bin, "raster", specFile], { encoding: "utf8" });
  return { ok: run.status === 0, output: `${run.stdout}${run.stderr}`.trim() };
}

/** `codapple raster <spec.json>`: the child process's side of `renderSvg`. */
export async function raster(specFile: string): Promise<void> {
  const spec = JSON.parse(readFileSync(specFile, "utf8")) as RasterSpec;
  const { chromium } = await import("playwright-core");
  const { findChrome } = await import("./chrome.js");
  // No GPU: a static picture needs none, and a machine runs one heavy GPU process at a time.
  const browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ["--disable-gpu"] });
  try {
    const page = await browser.newPage({ viewport: { width: Math.round(spec.view.width), height: Math.round(spec.view.height) } });
    const v = spec.view;
    const src = `data:image/svg+xml;base64,${Buffer.from(spec.svg).toString("base64")}`;
    // Shown as the page shows it: as an image (nothing in it runs), here at the view's place and scale.
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:#e9e4da;overflow:hidden">
<img id="d" src="${src}" style="position:absolute;left:${-v.x * v.scale}px;top:${-v.y * v.scale}px;width:${spec.work.width * v.scale}px;height:${spec.work.height * v.scale}px">
<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;left:0;top:0" width="${v.width}" height="${v.height}">${spec.marks}</svg>
</body></html>`);
    const loaded = await page.evaluate(async () => {
      const img = document.getElementById("d") as HTMLImageElement;
      try {
        await img.decode();
        return img.naturalWidth > 0;
      } catch {
        return false;
      }
    });
    if (!loaded) throw new Error("Chrome could not show drawing.svg as an image: check that it is valid SVG with xmlns=\"http://www.w3.org/2000/svg\" on the root");
    await page.screenshot({ path: spec.out, clip: { x: 0, y: 0, width: Math.round(v.width), height: Math.round(v.height) } });
  } finally {
    await browser.close();
  }
}
