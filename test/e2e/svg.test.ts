// An SVG drawing through the whole loop: made blank, asked for something, the
// mock agent edits drawing.svg through real `codapple` commands (done renders
// it in Chrome first), and the page swaps in the new image. `pnpm test:e2e`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { initWork } from "../../src/node/work.js";
import { serve } from "../../src/server/main.js";
import type { Served } from "../../src/server/main.js";
import { open, settled } from "../../src/dev/browser.js";
import type { Opened } from "../../src/dev/browser.js";
import { drive } from "../../src/dev/drive.js";

let served: Served;
let opened: Opened;
let work: string;

before(async () => {
  work = join(mkdtempSync(join(tmpdir(), "codapple-svg-")), "work");
  initWork(work, { kind: "picture", medium: "svg", title: "E2E SVG", intention: "", width: 800, height: 600 });
  served = await serve({ work, port: 0, agent: "mock", dev: false, quiet: true, mock: { delayMs: 30 } });
  opened = await open(served.url);
  await settled(opened.page);
});

after(async () => {
  await opened?.close();
  await served?.close();
});

const shownSrc = (o: Opened): Promise<string | null> => o.page.evaluate(() => document.querySelector(".figure-layer:not(.incoming) img.figure-svg")?.getAttribute("src") ?? null);

test("an SVG drawing: blank to start, shown as an image, and redrawn when its agent changes it", async () => {
  const page = opened.page;
  assert.ok(!existsSync(join(work, "figure.ts")));
  assert.match(readFileSync(join(work, "drawing.svg"), "utf8"), /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="800" height="600" viewBox="0 0 800 600">/);
  const first = await shownSrc(opened);
  assert.match(first ?? "", /drawing\.svg\?v=[0-9a-f]{12}$/);
  const title = "E2E SVG · codapple";
  assert.equal(await page.title(), title);
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "a red barn" }, { key: "Enter" }]);
  const firstFrame = await page.waitForFunction((idle) =>
    /^[🌑🌒🌓🌔🌕🌖🌗🌘] /u.test(document.title) && document.title.endsWith(idle) && document.title,
    title, { polling: 50, timeout: 10000 });
  await page.waitForFunction((previous) =>
    /^[🌑🌒🌓🌔🌕🌖🌗🌘] /u.test(document.title) && document.title !== previous,
    await firstFrame.jsonValue(), { polling: 50, timeout: 10000 });
  await page.waitForFunction((expected) => document.title === expected, title, { polling: 50, timeout: 30000 });
  await page.waitForFunction(() => document.querySelector(".chat .message.by-agent") !== null && document.querySelector(".chat .badge") === null, undefined, { timeout: 30000 });
  // done rendered it in Chrome, then committed the agent's SVG edit.
  const log = execFileSync("git", ["log", "--format=%s"], { cwd: work, encoding: "utf8" }).trim().split("\n");
  assert.match(log[0]!, /^captioned the picture/);
  assert.match(log.at(-1)!, /^init: picture \(SVG\)/);
  assert.match(readFileSync(join(work, "drawing.svg"), "utf8"), /<text id="codapple-mock-caption"[^>]*>mock agent: a red barn<\/text>\n<\/svg>/);
  await page.waitForFunction((v) => {
    const src = document.querySelector(".figure-layer:not(.incoming) img.figure-svg")?.getAttribute("src");
    return !!src && src !== v;
  }, first, { timeout: 10000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll(".figure-layer").length), 1);
  if (process.env.CODAPPLE_SHOTS) await page.screenshot({ path: join(process.env.CODAPPLE_SHOTS, "svg-done.png") });
});

test("codapple render of an SVG drawing: the work at its size, or a view's window with the thread's marks", () => {
  const bin = new URL("../../bin/codapple.js", import.meta.url).pathname;
  const run = (args: string[]): string => execFileSync(process.execPath, [bin, ...args], { cwd: work, encoding: "utf8" });
  const size = (png: string): [number, number] => {
    const b = readFileSync(png);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  assert.deepEqual(size(run(["render"]).trim()), [800, 600]);
  const thread = run(["tell", "here {point 400,300}"]).trim();
  assert.deepEqual(size(run(["render", "--thread", thread, "--view", "300 200 2", "--size", "500x300"]).trim()), [500, 300]);
});
