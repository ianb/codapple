// A drawing that draws the view itself, panned and zoomed against the view's
// limits in a headless Chrome. While the view moves the page slides the last
// drawing; when the figure draws the new view the slide lets go. The two must
// change in one frame: letting go before the figure had drawn showed the old
// drawing unslid, a jump back and forth at the end of a pan. What slides is a
// still of the live SVG (figure-still.ts), which costs the browser little.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { initWork } from "../../src/node/work.js";
import { refreshManifest } from "../../src/node/figure.js";
import { serve } from "../../src/server/main.js";
import type { Served } from "../../src/server/main.js";
import { open, settled } from "../../src/dev/browser.js";
import type { Opened } from "../../src/dev/browser.js";

const FIGURE = `import type { DrawTools, AcceptsDecl, ParamValues } from "@ianb/dapple";
const WORK = { width: 600, height: 900 };
export const size = WORK;
export const accepts = { params: { view: { type: "text", default: "", panel: false } } } as const satisfies AcceptsDecl;
export function draw(d: DrawTools<typeof accepts>, _m: undefined, p: ParamValues<typeof accepts.params>) {
  const [x, y, scale] = p.view === "" ? [0, 0, 1] : (p.view.split(" ").map(Number) as [number, number, number]);
  return d.group({ translate: [-x * scale, -y * scale], scale }, [
    d.rect(0, 0, 600, 900, { fill: "#cfe8ff" }),
    Array.from({ length: 54 }, (_, i) => d.rect(20 + (i % 6) * 100, 20 + Math.floor(i / 6) * 100, 60, 60, { fill: i % 2 ? "#e03131" : "#2f9e44" })),
  ]);
}
`;

// In the page: where each copy's drawing is on screen, read from its camera group (the live SVG's
// root <g>), each time the page moves the slid copy and on every frame. The copy that draws the view
// must be where the whole-work copy under it is: the page places both from the same view.
const WATCH = `(() => {
  const w = { worst: 0, at: "", samples: 0, letGo: 0, stills: 0 };
  window.__views = w;
  const cam = (fig) => fig.querySelector(".dapple-svg > svg > g").getScreenCTM();
  const check = (why) => {
    const figs = document.querySelectorAll(".figure-layer.draws-view:not(.incoming) .figure-fig");
    // (Slid right off the stage, the copy waits unseen: nothing of it to be out of place.)
    if (figs.length !== 2 || figs[1].style.visibility === "hidden") return;
    const u = cam(figs[0]), o = cam(figs[1]);
    // The far corner of an 800 px span too, so a wrong scale counts.
    const off = Math.max(Math.abs(u.e - o.e), Math.abs(u.f - o.f), Math.abs(u.e + 800 * u.a - o.e - 800 * o.a), Math.abs(u.f + 800 * u.d - o.f - 800 * o.d));
    w.samples++;
    if (why === "moved" && figs[1].style.transform === "") w.letGo++;
    if (why === "moved" && figs[1].classList.contains("still") && getComputedStyle(figs[1].querySelector(".figure-still")).display === "block" && getComputedStyle(figs[1].querySelector(".dapple-svg")).visibility === "hidden") w.stills++;
    if (off > w.worst) { w.worst = off; w.at = why + ": under " + [u.e, u.f, u.a].map(n => n.toFixed(2)) + " over " + [o.e, o.f, o.a].map(n => n.toFixed(2)) + " slide " + JSON.stringify(figs[1].style.transform); }
  };
  const over = document.querySelectorAll(".figure-layer.draws-view:not(.incoming) .figure-fig")[1];
  new MutationObserver(() => check("moved")).observe(over, { attributes: true, attributeFilter: ["style"] });
  const frame = () => { check("frame"); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
})()`;

type Watch = { worst: number; at: string; samples: number; letGo: number; stills: number };
type View = { x: number; y: number; scale: number };

let served: Served;
let opened: Opened;
let work: string;

before(async () => {
  work = join(mkdtempSync(join(tmpdir(), "codapple-views-")), "work");
  initWork(work, { kind: "map", title: "Views", intention: "", width: 600, height: 900 });
  writeFileSync(join(work, "figure.ts"), FIGURE);
  refreshManifest(work);
  served = await serve({ work, port: 0, agent: "external", dev: false, quiet: true });
  opened = await open(served.url);
  await settled(opened.page);
});

after(async () => {
  await opened?.close();
  await served?.close();
});

test("a drawing that draws the view stays put when a pan or zoom is pushed past the view's limits", async () => {
  const { page } = opened;
  await page.waitForSelector(".figure-layer.draws-view:not(.incoming) .figure-fig:nth-child(2) .dapple-svg > svg > g");
  const box = (await page.locator(".stage").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const view = (): Promise<View> => page.evaluate(() => (window as unknown as { codapple: { model: () => { view: View } } }).codapple.model().view);
  const wheel = async (dx: number, dy: number, times: number, zoom = false): Promise<void> => {
    if (zoom) await page.keyboard.down("Control");
    for (let i = 0; i < times; i++) {
      await page.mouse.wheel(dx, dy);
      await page.waitForTimeout(8);
    }
    if (zoom) await page.keyboard.up("Control");
  };
  /** Long enough for the view to settle, the figure to draw it and the slide to let go. */
  const rest = (): Promise<void> => page.waitForTimeout(450);
  // Zoomed in until the work is wider and taller than the stage.
  await wheel(0, -20, 8, true);
  await rest();
  const zoomed = await view();
  assert.ok(600 * zoomed.scale > box.width + 100 && 900 * zoomed.scale > box.height + 100, "zoomed in past the stage on both axes");
  await page.evaluate(WATCH);
  // Each edge: pan into it and keep pushing, with a pause in the middle so a redraw lands on the way.
  for (const [dx, dy] of [[0, -90], [0, 90], [-90, 0], [90, 0]] as const) {
    await wheel(dx, dy, 12);
    await rest();
    await wheel(dx, dy, 50);
    await rest();
    const v = await view();
    // At the limit: the work's edge a margin (20 px) inside the stage's.
    if (dy < 0) assert.equal(v.y, 20);
    if (dy > 0) assert.equal(Math.round(v.y + 900 * v.scale), Math.round(box.height - 20));
    if (dx < 0) assert.equal(v.x, 20);
    if (dx > 0) assert.equal(Math.round(v.x + 600 * v.scale), Math.round(box.width - 20));
  }
  // Zoom out past the whole work, then in past the closest zoom.
  await wheel(0, 20, 40, true);
  await rest();
  await wheel(0, -20, 60, true);
  await rest();
  assert.equal((await view()).scale, 8);
  const seen = await page.evaluate(() => (window as unknown as { __views: Watch }).__views);
  assert.ok(seen.samples > 100, `the page was watched (${seen.samples} samples)`);
  assert.ok(seen.letGo >= 6, `the figure drew new views and the slide let go (${seen.letGo} times)`);
  // The param rounds the view (0.1 work units, 0.0001 of scale): under a pixel at any zoom.
  assert.ok(seen.worst < 1, `the drawn view is ${seen.worst.toFixed(1)} px from where the view puts it (${seen.at})`);
  // What moved was mostly a still of the live SVG, and the copy under shows its still throughout.
  assert.ok(seen.stills > 50, `the sliding figure showed its still (${seen.stills} moves)`);
  const [under, over] = await page.evaluate(() => [...document.querySelectorAll(".figure-layer.draws-view:not(.incoming) .figure-fig")].map((f) => f.classList.contains("still")));
  assert.deepEqual([under, over], [true, false]);
  // At rest the slide has let go and the figure has the view.
  const slide = await page.evaluate(() => (document.querySelectorAll(".figure-layer.draws-view:not(.incoming) .figure-fig")[1] as HTMLElement).style.transform);
  assert.equal(slide, "");
});

test("a preset of a drawing that draws the view keeps the view, and choosing it brings the editor's view there", async () => {
  const { page } = opened;
  const { manifestAt } = await import("../../src/node/figure.js");
  const { readJournal } = await import("../../src/node/work.js");
  const { viewFromParam } = await import("../../src/shared/journal.js");
  const view = (): Promise<View> => page.evaluate(() => (window as unknown as { codapple: { model: () => { view: View } } }).codapple.model().view);
  const preset = (name: string | null): Promise<unknown> => page.waitForFunction((n) => (window as unknown as { codapple: { figure: () => { preset: string | null } | null } }).codapple.figure()?.preset === n, name);
  // Its only param is the view, which the editor owns: nothing for the sidebar, so no Parameters section.
  assert.equal(await page.locator(".toolbar [data-params]").count(), 0);
  assert.equal(await page.locator("[data-time]").count(), 0, "no time, no Time section");
  assert.equal(await page.locator(".toolbar [data-presets]").count(), 1, "every dapple figure has Presets, in the sidebar");
  assert.equal(await page.locator(".stage [data-presets]").count(), 0);
  const saved = await view();
  await page.locator(".preset-name").fill("Corner");
  await page.locator(".preset-save").click();
  await preset("Corner");
  const recipe = manifestAt(work).moments!["Corner"]!;
  assert.equal(recipe.inputs, undefined, "the view is the whole state: no inputs file");
  const kept = viewFromParam(recipe.params?.["view"]) ?? assert.fail("no view in the preset");
  assert.ok(Math.abs(kept.scale - saved.scale) < 0.001 && Math.abs(kept.x - saved.x) < 1 && Math.abs(kept.y - saved.y) < 1, `the preset's view ${JSON.stringify(kept)} is the view saved ${JSON.stringify(saved)}`);
  // Away, then back by the preset.
  await page.evaluate(() => (window as unknown as { codapple: { dispatch: (m: unknown) => void } }).codapple.dispatch({ type: "viewReset" }));
  await page.waitForTimeout(450);
  assert.notEqual((await view()).scale, saved.scale);
  await page.getByLabel("Preset", { exact: true }).selectOption("Corner");
  await preset("Corner");
  const back = await view();
  assert.ok(Math.abs(back.scale - saved.scale) < 0.001 && Math.abs(back.x - saved.x) < 1 && Math.abs(back.y - saved.y) < 1, `the view ${JSON.stringify(back)} is back at ${JSON.stringify(saved)}`);
  // A message's state leaves the view out of the params (the message's own view has it).
  await page.locator("[data-segment='0']").click();
  await page.keyboard.type("this corner");
  await page.keyboard.press("Enter");
  await page.locator(".chat .message.by-person .figure-tag").waitFor();
  const message = readJournal(work).findLast((e) => e.type === "message");
  assert.deepEqual(message?.figure?.params, {});
  assert.equal(message?.figure?.preset, "Corner");
  assert.ok(message?.view !== undefined);
  // A state link on a drawing that draws the view: its view is the editor's, and the figure draws it there, live.
  await page.evaluate(() => (window as unknown as { codapple: { dispatch: (m: unknown) => void } }).codapple.dispatch({ type: "start", start: { state: "view=120,300,3" } }));
  await page.waitForFunction(() => {
    const app = (window as unknown as { codapple: { model: () => { view: View; toast: string | null }; figure: () => { preset: string | null; params: Record<string, unknown> } | null } }).codapple;
    return app.model().view.scale === 3 && app.figure() !== null && app.figure()!.preset === null && app.figure()!.params["view"] === "120 300 3";
  });
  assert.deepEqual(await view(), { scale: 3, x: -360, y: -900 });
  assert.equal(await page.locator(".figure-layer.draws-view:not(.incoming) .figure-fig:nth-child(2) .dapple-svg > svg > g").count(), 1);
});
