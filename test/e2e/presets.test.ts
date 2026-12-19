// Presets, time and the figure's state, end to end, on a figure with time and
// parameters: the time bar (pause, play, space, the scrubber back and past
// the furthest tick), the sidebar's parameters, saving a preset and starting
// live at it, a message that keeps the state it was sent on (with its
// recorded inputs as a file), a mark that keeps the tick it was made at, the
// tag that returns the figure to a message's state, and `codapple render
// --message` reproducing the state headless.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { manifestAt, refreshManifest, writeManifest } from "../../src/node/figure.js";
import { initWork, readJournal } from "../../src/node/work.js";
import { serve } from "../../src/server/main.js";
import type { Served } from "../../src/server/main.js";
import { open, settled } from "../../src/dev/browser.js";
import type { Opened } from "../../src/dev/browser.js";
import { drive } from "../../src/dev/drive.js";
import type { MessageEntry } from "../../src/shared/journal.js";

const SHOTS = process.env["CODAPPLE_SHOTS"];
const CLI = join(import.meta.dirname, "../../bin/codapple.js");

// Each tick moves x by speed (twice that with winds on); a press on the drawing is handled, so the page's summary
// shows the model then. The model logs itself each tick, so a headless render's transcript says what state it reached.
const FIGURE = `import type { DrawTools, Msg, UpdateTools } from "@ianb/dapple";
const WORK = { width: 600, height: 400 };
export const size = WORK;
export const accepts = { time: "always", pointer: ["down"], params: {
  speed: { type: "number", min: 0, max: 5, step: 1, default: 1, label: "Speed", hint: "How far the dot moves each tick" },
  winds: { type: "boolean", default: false, label: "Winds", hint: "Double the speed" },
  look: { type: "select", options: ["day", "night"], default: "day", label: "Look" },
  gust: { type: "button", label: "Gust" },
  secret: { type: "number", min: 0, max: 1, default: 0, panel: false },
} } as const;
export function init() { return { ticks: 0, x: 0, gusts: 0, taps: 0 }; }
type Model = ReturnType<typeof init>;
export function update(m: Model, msg: Msg<typeof accepts>, u: UpdateTools<typeof accepts>): Model {
  if (msg.type === "tick") {
    const next = { ...m, ticks: m.ticks + 1, x: m.x + u.params.speed * (u.params.winds ? 2 : 1) };
    u.log("state " + JSON.stringify({ ...next, speed: u.params.speed, winds: u.params.winds }));
    return next;
  }
  if (msg.type === "button") return { ...m, gusts: m.gusts + 1 };
  if (msg.type === "pointer") { u.handled("tap"); return { ...m, taps: m.taps + 1 }; }
  return m;
}
export function summary(m: Model) { return m; }
export function draw(d: DrawTools<typeof accepts>, m: Model, p: { look: string; winds: boolean }) {
  return [d.background(p.look === "night" ? "#1b2a41" : "#f4f1e8"), d.rect(20, 180, 560, 40, { fill: p.winds ? "#9fc3d6" : "#e6d6a8" }), d.circle(30 + (m.x % 540), 200, 16 + m.gusts * 4, { fill: "#d6336c" })];
}`;

type Figure = { tick: number; furthest: number; paused: boolean; seed: number; params: Record<string, unknown>; preset: string | null; version: string };
const figure = (page: Page): Promise<Figure | null> => page.evaluate(() => (window as unknown as { codapple: { figure: () => Figure | null } }).codapple.figure());
const live = async (page: Page): Promise<Figure> => (await figure(page)) ?? assert.fail("no live figure");
/** Wait for the live figure to be as `test` says (an expression over `f`); a timeout says what it was instead. */
const until = (page: Page, test: string): Promise<unknown> =>
  page.waitForFunction(`(() => { const f = window.codapple.figure(); return f !== null && (${test}); })()`, undefined, { timeout: 15000 }).catch(async () => {
    const model = await page.evaluate(() => {
      const m = (window as unknown as { codapple: { model: () => { start: unknown; toast: unknown; figureRun: unknown } } }).codapple.model();
      return { start: m.start, toast: m.toast, figureRun: m.figureRun };
    });
    assert.fail(`waited for ${test}; the figure is ${JSON.stringify(await figure(page))}, the model ${JSON.stringify(model)}`);
  });
const summary = async (page: Page): Promise<{ ticks: number; x: number; gusts: number; taps: number }> => JSON.parse((await page.locator(".figure-controls output").textContent()) ?? "{}");
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS === undefined) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const box = async (page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> => (await page.locator(selector).boundingBox()) ?? assert.fail(`no ${selector}`);
const tool = (t: object): string => `[data-tool='${JSON.stringify(t)}']`;
const lastMessage = (dir: string): MessageEntry => readJournal(dir).findLast((e): e is MessageEntry => e.type === "message" && e.by === "person") ?? assert.fail("no message");
/** The last state a headless render logged: the model and params after its last tick. */
function rendered(dir: string, args: string[]): { ticks: number; x: number; gusts: number; taps: number; speed: number; winds: boolean } {
  const out = execFileSync(process.execPath, [CLI, "render", ...args], { cwd: dir, encoding: "utf8" });
  const transcript = /transcript: (.*)/.exec(out)?.[1] ?? assert.fail(out);
  const line = readFileSync(transcript, "utf8").split("\n").findLast((l) => l.includes("state {")) ?? assert.fail("no state line");
  return JSON.parse(line.slice(line.indexOf("{")));
}

let dir: string;
let served: Served;
let opened: Opened;

before(async () => {
  // The real path: dapple's manifest digest differs between a path through a symlink (macOS's /var) and the real one a
  // command run in the folder sees, and a changed digest is a new build of the figure, which starts afresh.
  dir = join(realpathSync(mkdtempSync(join(tmpdir(), "codapple-presets-"))), "work");
  initWork(dir, { kind: "picture", title: "Presets", intention: "", width: 600, height: 400 });
  writeFileSync(join(dir, "figure.ts"), FIGURE);
  refreshManifest(dir);
  served = await serve({ work: dir, port: 0, agent: "external", dev: false, quiet: true });
  opened = await open(served.url);
  await settled(opened.page);
});

after(async () => {
  await opened?.close();
  await served?.close();
});

test("time: the bar plays, pauses and restarts; space toggles; nothing moves as the tick grows", async () => {
  const { page } = opened;
  await page.locator("[data-time]").waitFor();
  assert.equal(await page.locator(".dapple-toolbar, .dapple-params").count(), 0, "dapple's own transport and panel are off");
  await until(page, "f.tick > 20 && !f.paused");
  // The figure's controls are sections of the sidebar; nothing is laid over the drawing.
  assert.equal(await page.locator(".stage .figure-controls, .stage [data-time], .stage [data-presets]").count(), 0);
  assert.equal(await page.locator(".toolbar [data-time], .toolbar [data-presets], .toolbar [data-figure-info], .toolbar [data-params]").count(), 4);
  const slots = async (): Promise<string> => JSON.stringify(await Promise.all([".toolbar", ".toolbar [data-time]", ".time-bar .play", ".time-bar .restart", ".time-bar .scrub", ".time-bar .clock", ".toolbar [data-presets]", ".presets select", ".preset-save", ".toolbar [data-figure-info]", ".toolbar [data-params]", ".stage"].map((s) => box(page, s))));
  const playing = await slots();
  await shot(page, "presets-1-playing");
  await page.locator(".time-bar .play").click();
  await until(page, "f.paused");
  const at = (await live(page)).tick;
  await page.waitForTimeout(150);
  assert.equal((await live(page)).tick, at, "paused: the tick holds");
  assert.equal(await slots(), playing, "pausing moves no control");
  const step = page.getByRole("button", { name: "Next frame" });
  await step.click();
  await step.click();
  await until(page, `f.paused && f.tick === ${at + 2}`);
  // Space, with focus on the page (not in the text box): play, then pause.
  await page.locator(".topbar .title").click();
  await page.keyboard.press("Space");
  await until(page, `!f.paused && f.tick > ${at}`);
  await page.keyboard.press("Space");
  await until(page, "f.paused");
  // In the message box a space is a space.
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "a b" }]);
  assert.equal((await live(page)).paused, true);
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.locator(".time-bar .restart").click();
  await until(page, "f.tick === 0 && f.furthest === 0 && f.paused");
  assert.equal(await slots(), playing, "restarting moves no control");
});

test("parameters are in the sidebar, set the figure, and hold their place; host-owned ones are not shown", async () => {
  const { page } = opened;
  const names = await page.locator(".toolbar [data-params] [data-param]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset["param"]));
  assert.deepEqual(names, ["speed", "winds", "look", "gust"]);
  // (Measured with the parameters scrolled to their top: they scroll in their own area, which is not a move.)
  const places = async (): Promise<string> => {
    await page.locator(".params-list").evaluate((el) => void (el.scrollTop = 0));
    return JSON.stringify(await Promise.all([".toolbar [data-params]", "[data-param=winds]", "[data-param=look]", ".toolbar [data-time]", ".toolbar [data-presets]", ".stage", tool({ mode: "pan" })].map((s) => box(page, s))));
  };
  const before = await places();
  await page.locator("[data-param=winds]").check();
  await page.locator("[data-param=speed]").evaluate((el: HTMLInputElement) => {
    el.value = "3";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.locator("[data-param=look]").selectOption("night");
  await page.locator("[data-param=gust]").click();
  await until(page, "f.params.winds === true && f.params.speed === 3 && f.params.look === 'night'");
  assert.equal(await page.locator(".param-value").first().textContent(), "3");
  assert.equal(await places(), before, "changing values moves nothing");
  await shot(page, "presets-2-paused-params");
});

test("the scrubber goes back through what happened and forward past it; dragging pauses", async () => {
  const { page } = opened;
  await page.locator(".time-bar .play").click();
  await until(page, "f.tick > 90");
  // Playing at the front still leaves the initial range available.
  assert.equal(await page.locator(".time-bar .clock").textContent(), "");
  assert.ok(await page.locator(".time-bar .scrub").evaluate((el: HTMLInputElement) => Number(el.max) >= 300 && Number(el.max) >= Number(el.value)));
  // A real drag on the track: it pauses, and the drawing follows.
  const track = await box(page, ".time-bar .scrub");
  await page.mouse.move(track.x + track.width * 0.5, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + 4, track.y + track.height / 2, { steps: 6 });
  await until(page, "f.paused && f.tick < 40");
  const furthest = (await live(page)).furthest;
  assert.ok(furthest > 90);
  await page.mouse.up();
  // Exactly tick 30, then tick 60: the params the figure had then are the params it has (set at tick 0, so still set).
  const seek = (tick: number): Promise<void> => page.locator(".time-bar .scrub").evaluate((el: HTMLInputElement, t) => {
    el.value = String(t);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, tick);
  await seek(30);
  await until(page, "f.tick === 30");
  assert.equal((await live(page)).furthest, furthest, "going back keeps what was recorded");
  await page.locator(`.time-bar .clock[data-tick="30"][data-furthest="${furthest}"]`).filter({ hasText: /^0:00 \/ 0:0\d$/ }).waitFor();
  await page.getByRole("button", { name: "Next frame" }).click();
  await until(page, `f.tick === 31 && f.paused && f.furthest === ${furthest}`);
  // Past the furthest tick: time is played on, with no inputs.
  await seek(furthest + 100);
  await until(page, `f.tick === ${furthest + 100} && f.furthest === ${furthest + 100} && f.paused`);
  await seek(60);
  await until(page, "f.tick === 60");
  await shot(page, "presets-3-scrubbed");
});

test("save a preset from the page, start live at it, and delete one", async () => {
  const { page } = opened;
  // Paused at tick 60, with winds on, speed 3, night, one gust (all set at tick 0).
  const state = await live(page);
  // The sections keep their size and place with a name typed, a preset chosen and a notice up.
  const sections = async (): Promise<string> => JSON.stringify(await Promise.all([".toolbar [data-time]", ".toolbar [data-presets]", ".toolbar [data-figure-info]", ".toolbar [data-params]", ".stage"].map((s) => box(page, s))));
  const empty = await sections();
  await page.locator(".preset-name").fill("Windy night");
  assert.equal(await sections(), empty);
  await page.locator(".preset-save").click();
  await until(page, "f.preset === 'Windy night'");
  await page.locator(".presets .notice").filter({ hasText: "Saved “Windy night”" }).waitFor();
  assert.equal(await sections(), empty, "a notice and a chosen preset move nothing");
  const recipe = manifestAt(dir).moments!["Windy night"]!;
  assert.deepEqual({ at: recipe.at, seed: recipe.seed }, { at: 59, seed: state.seed });
  const lines = JSON.parse(readFileSync(join(dir, recipe.inputs!), "utf8")) as { type: string; name?: string; tick?: number }[];
  assert.deepEqual(lines.map((l) => `${l.type} ${l.name} @${l.tick}`), ["param winds @0", "param speed @0", "param look @0", "button gust @0"]);
  // The page is now on the new build, live at the preset: the same tick and params, paused.
  const at = await live(page);
  assert.deepEqual({ tick: at.tick, paused: at.paused, params: at.params }, { tick: 60, paused: true, params: state.params });
  assert.equal(await page.locator(".presets select").inputValue(), "Windy night");
  // Play on: no longer exactly the preset. Then choose it again: back at it, live.
  await page.locator(".time-bar .play").click();
  await until(page, "f.tick > 100 && f.preset === null");
  assert.equal(await page.locator(".presets select").inputValue(), "");
  await page.locator(".presets select").selectOption("Windy night");
  await until(page, "f.preset === 'Windy night' && f.tick === 60 && f.paused && f.params.winds === true && f.params.speed === 3");
  await shot(page, "presets-4-preset-chosen");
  // It is live: it plays on from there.
  await page.keyboard.press("Space");
  await until(page, "f.tick > 70");
  await page.keyboard.press("Space");
  // A second preset, deleted again.
  await page.locator(".preset-name").fill("Scratch");
  await page.locator(".preset-save").click();
  await until(page, "f.preset === 'Scratch'");
  await page.locator(".preset-delete").click();
  await page.locator(".preset-delete").click();
  await page.waitForFunction(() => !Array.from(document.querySelectorAll(".presets option")).some((o) => o.textContent === "Scratch"));
  assert.deepEqual(Object.keys(manifestAt(dir).moments!).sort(), ["Windy night", "start"]);
});

test("a message keeps the figure's state and its inputs; the tag returns to it; codapple render reproduces it", async () => {
  const { page } = opened;
  await page.locator(".presets select").selectOption("Windy night");
  await until(page, "f.preset === 'Windy night' && f.tick === 60");
  // Sent exactly at the preset.
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "too fast here" }, { key: "Enter" }]);
  await page.locator(".chat .message.by-person .figure-tag").first().waitFor();
  const first = lastMessage(dir);
  assert.deepEqual({ tick: first.figure?.tick, paused: first.figure?.paused, preset: first.figure?.preset, params: first.figure?.params, exact: first.figure?.replay.exact, at: first.figure?.replay.at },
    { tick: 60, paused: true, preset: "Windy night", params: { speed: 3, winds: true, look: "night", secret: 0 }, exact: true, at: 59 });
  assert.ok(existsSync(join(dir, first.figure!.replay.inputs!)), "the recorded inputs are a file in the work");
  assert.match(first.figure!.replay.inputs!, /^assets\/inputs\//);
  assert.match((await page.locator(".chat .message.by-person .figure-tag").first().textContent()) ?? "", /preset Windy night · tick 60 · paused/);
  // Headless, the same state: 60 ticks at speed 3 with winds on.
  assert.deepEqual(rendered(dir, ["--message", first.id]), { ticks: 60, x: 360, gusts: 1, taps: 0, speed: 3, winds: true });

  // Play on, change a param on the way, press the drawing (its summary shows the model then), and point while it plays.
  // Enter leaves the next draft focused, so Space would type into the message.
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-segment")), "0");
  await page.locator(".time-bar .play").click();
  await until(page, "f.tick > 90");
  await page.locator("[data-param=winds]").uncheck();
  await until(page, "f.params.winds === false");
  await drive(page, [{ clickOn: tool({ mode: "mark", shape: "point" }) }, { click: [300, 200] }]);
  await page.locator(".composer .chip").waitFor();
  await page.waitForTimeout(120);
  // The mark put the caret in the message, where a space is a space: pause with the button.
  await page.locator(".time-bar .play").click();
  await until(page, "f.paused");
  // While paused, at this tick: a press on the drawing. It is an input at the tick the figure waits at.
  await drive(page, [{ clickOn: tool({ mode: "pan" }) }, { waitFor: ".stage.use .dapple-canvas" }, { click: [300, 100] }]);
  await page.locator(".figure-controls output").filter({ hasText: '"taps":1' }).waitFor();
  const seen = await summary(page);
  const now = await live(page);
  assert.equal(seen.ticks, now.tick);
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "and this" }, { key: "Enter" }]);
  await page.locator(".chat .message.by-person .figure-tag").nth(1).waitFor();
  await shot(page, "presets-5-message-tags");
  const second = lastMessage(dir);
  const f = second.figure!;
  assert.deepEqual({ tick: f.tick, paused: f.paused, preset: f.preset, winds: f.params["winds"], exact: f.replay.exact, at: f.replay.at }, { tick: now.tick, paused: true, preset: undefined, winds: false, exact: false, at: now.tick });
  // The mark was made while it played: it has its own tick, before the message's.
  const mark = second.marks[0]!;
  assert.ok(mark.tick !== undefined && mark.tick > 90 && mark.tick < now.tick, `mark tick ${mark.tick} of ${now.tick}`);
  assert.match((await page.locator(".chat .message.by-person").nth(1).locator(".chip").textContent()) ?? "", new RegExp(`@${mark.tick}`));
  const said = execFileSync(process.execPath, [CLI, "thread", "chat"], { cwd: dir, encoding: "utf8" });
  assert.match(said, new RegExp(`figure state, recorded by the page: tick ${now.tick} · paused .*seed 42; to see it: codapple render --message ${second.id}; the render is one tick later`));
  assert.match(said, new RegExp(`\\{point 300,200 @${mark.tick}\\}`));
  assert.match(said, new RegExp(`mark \\d+ was made at tick ${mark.tick}; to see it then: codapple render --message ${second.id} --mark \\d+`));
  // Headless: the press was made while paused at this tick, so the replay is one tick on, at the speed then (3, winds off).
  assert.deepEqual(rendered(dir, ["--message", second.id]), { ticks: seen.ticks + 1, x: seen.x + 3, gusts: 1, taps: 1, speed: 3, winds: false });
  // And the mark's own tick: before the press.
  const then = rendered(dir, ["--message", second.id, "--mark", /mark (\d+) was made/.exec(said)![1]!]);
  assert.deepEqual({ ticks: then.ticks, taps: then.taps }, { ticks: mark.tick, taps: 0 });
  assert.ok(then.x < seen.x);

  await page.locator(".chat .message.by-person").nth(1).locator(".chip").click();
  const back = page.locator(".mark-return");
  await back.waitFor();
  assert.equal((await live(page)).tick, now.tick);
  await back.click();
  await until(page, `f.tick === ${mark.tick} && f.paused && f.params.winds === false`);
  // The summary is published after a handled input. This must be the first tap.
  await drive(page, [{ clickOn: tool({ mode: "pan" }) }, { waitFor: ".stage.use .dapple-canvas" }, { click: [300, 100] }]);
  await page.locator(".figure-controls output").filter({ hasText: '"taps":1' }).waitFor({timeout:5000});
  assert.equal((await summary(page)).x, then.x);

  // The first message's tag brings the figure back to its state, live.
  await page.locator(".chat .message.by-person .figure-tag").first().click();
  await until(page, "f.tick === 60 && f.paused && f.params.winds === true && f.preset === 'Windy night'");
  // The second's: the replay of a state with an input made while paused, one tick on.
  await page.locator(".chat .message.by-person .figure-tag").nth(1).click();
  await until(page, `f.tick === ${now.tick + 1} && f.paused && f.params.winds === false && f.preset === null`);
  // The reply refers to an earlier point across an intervening message.
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "which moment?" }, { key: "Enter" }]);
  await page.locator(".chat .message.by-person").nth(2).waitFor();
  // An agent may have repeated just the point, with a new ID and no tick.
  execFileSync(process.execPath, [CLI, "say", "Over here {point 300,200}", "--thread", "chat"], { cwd: dir });
  await page.locator(".chat .message.by-agent .chip").last().click({timeout:5000});
  await back.filter({hasText: "Matching point"}).click({timeout:5000});
  await until(page, `f.tick === ${mark.tick} && f.paused && f.params.winds === false`);
  // Mark while paused, then step forward before sending.
  await drive(page, [{ clickOn: tool({ mode: "mark", shape: "point" }) }, { click: [250, 150] }]);
  await page.getByRole("button", { name: "Next frame" }).click();
  await until(page, `f.tick === ${mark.tick + 1} && f.paused`);
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "before the step" }, { key: "Enter" }]);
  await page.locator(".chat .message.by-person").nth(3).locator(".chip").click({ timeout: 5000 });
  await back.click({ timeout: 5000 });
  await until(page, `f.tick === ${mark.tick} && f.paused`);
  // The agent's view of the work lists the parameters and presets.
  const read = execFileSync(process.execPath, [CLI, "read"], { cwd: dir, encoding: "utf8" });
  assert.match(read, /speed: number 0\.\.5 step 1, default 1, labelled "Speed" \(How far the dot moves each tick\); the person sets it in the sidebar/);
  assert.match(read, /secret: number 0\.\.1, default 0; not shown to the person/);
  assert.match(read, /"Windy night": \{"inputs":/);
  // `--param` starts a plain render with a param set.
  assert.deepEqual(rendered(dir, ["--ticks", "10", "--param", "speed=2", "--param", "winds=true"]), { ticks: 10, x: 40, gusts: 0, taps: 0, speed: 2, winds: true });
});

test("presets change under a running figure: an agent's edit to dapple.json shows in the menu, and nothing restarts; nor does Save preset", async () => {
  const { page } = opened;
  // (The agent's edits are made here as it makes them: by writing dapple.json and an inputs file in the work.)
  const agentWrites = (change: (moments: NonNullable<ReturnType<typeof manifestAt>["moments"]>) => object): void => writeManifest(dir, { ...manifestAt(dir), moments: change(manifestAt(dir).moments ?? {}) as never });
  const option = (name: string, there: boolean): Promise<unknown> => page.waitForFunction(([n, t]) => Array.from(document.querySelectorAll(".presets option")).some((o) => o.textContent === n) === t, [name, there] as const);
  // The figure on show keeps its element as long as it is not mounted again.
  const stamp = (): Promise<void> => page.evaluate(() => void ((document.querySelector(".figure-layer:not(.incoming)") as unknown as { stamped: boolean }).stamped = true));
  const stamped = (): Promise<boolean> => page.evaluate(() => (document.querySelector(".figure-layer:not(.incoming)") as unknown as { stamped?: boolean }).stamped === true);
  await page.locator(".presets select").selectOption("@start");
  await until(page, "f.tick > 5 && !f.paused && f.preset === null && f.params.speed === 1");
  await page.locator("[data-param=speed]").evaluate((el: HTMLInputElement) => {
    el.value = "2";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(page, "f.params.speed === 2 && f.tick > 30");
  await stamp();
  const before = await live(page);
  const manifest = manifestAt(dir);
  writeManifest(dir, { ...manifest, hosts: { ...manifest.hosts, codapple: { ...manifest.hosts?.codapple as object, durationSeconds: 45 } } });
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>(".time-bar .scrub")?.max === "2700");
  assert.equal(await stamped(), true, "changing the time span does not restart the figure");
  // The agent adds a preset: it is in the menu at once, and the figure plays on with the param as the person set it.
  agentWrites((moments) => ({ ...moments, "Agent's pick": { at: 44, params: { speed: 4 } } }));
  await option("Agent's pick", true);
  await until(page, `f.tick > ${before.tick + 10}`);
  const after = await live(page);
  assert.deepEqual({ version: after.version, paused: after.paused, speed: after.params["speed"], preset: after.preset }, { version: before.version, paused: false, speed: 2, preset: null });
  assert.equal(await stamped(), true, "the figure was not mounted again");
  // Chosen, it is that preset; the agent edits it, and the menu no longer says the figure is at it. Still no restart.
  await page.locator(".presets select").selectOption("Agent's pick");
  await until(page, "f.preset === \"Agent's pick\" && f.tick === 45 && f.params.speed === 4");
  await stamp();
  agentWrites((moments) => ({ ...moments, "Agent's pick": { at: 59, params: { speed: 4 } } }));
  await until(page, "f.preset === null");
  assert.equal(await page.locator(".presets select").inputValue(), "");
  assert.deepEqual({ tick: (await live(page)).tick, stamped: await stamped() }, { tick: 45, stamped: true });
  // Chosen again, it is the edited one. Then the agent deletes it: gone from the menu, the figure as it was.
  await page.locator(".presets select").selectOption("Agent's pick");
  await until(page, "f.preset === \"Agent's pick\" && f.tick === 60");
  await stamp();
  agentWrites(({ "Agent's pick": _gone, ...moments }) => moments);
  await option("Agent's pick", false);
  await until(page, "f.preset === null && f.tick === 60");
  assert.equal(await stamped(), true);
  // An edit to a preset's inputs file: no restart either, and choosing the preset afterwards replays the new file.
  await page.locator(".presets select").selectOption("Windy night");
  await until(page, "f.preset === 'Windy night' && f.tick === 60 && f.params.speed === 3");
  await stamp();
  const file = join(dir, manifestAt(dir).moments!["Windy night"]!.inputs!);
  writeFileSync(file, JSON.stringify([...(JSON.parse(readFileSync(file, "utf8")) as unknown[]), { tick: 5, type: "param", name: "speed", value: 1 }]));
  await until(page, "f.preset === null");
  assert.deepEqual({ tick: (await live(page)).tick, speed: (await live(page)).params["speed"], stamped: await stamped() }, { tick: 60, speed: 3, stamped: true });
  await page.locator(".presets select").selectOption("Windy night");
  await until(page, "f.preset === 'Windy night' && f.tick === 60 && f.params.speed === 1");
  // Save preset from the page: the figure goes on as it is, at the preset just saved.
  await page.keyboard.press("Escape");
  await page.locator(".time-bar .play").click();
  await until(page, "f.tick > 80");
  await page.locator(".time-bar .play").click();
  await until(page, "f.paused");
  await stamp();
  const at = await live(page);
  await page.locator(".preset-name").fill("Kept");
  await page.locator(".preset-save").click();
  await until(page, "f.preset === 'Kept'");
  await option("Kept", true);
  assert.equal(await page.locator(".presets select").inputValue(), "Kept");
  assert.deepEqual({ ...(await live(page)), preset: null }, { ...at, preset: null });
  assert.equal(await stamped(), true, "saving did not mount the figure again");
  assert.equal(manifestAt(dir).moments!["Kept"]!.at, at.tick - 1);
});
