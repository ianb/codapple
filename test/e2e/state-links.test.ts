// State links, end to end: the mock agent answers with links to states of a figure with time and params
// ([words](state:…)); the person clicks one and the live figure, and the sidebar, are at that state; the keyboard
// presses one too; a link the figure cannot take is refused when the agent writes it; `codapple render --state`
// renders the same state; and a link that no longer applies after the figure changes does nothing but say so.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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

const SHOTS = process.env["CODAPPLE_SHOTS"];
const CLI = join(import.meta.dirname, "../../bin/codapple.js");

const figureSource = (params: string): string => `import type { DrawTools, Msg, UpdateTools } from "@ianb/dapple";
const WORK = { width: 600, height: 400 };
export const size = WORK;
export const accepts = { time: "always", pointer: ["down"], params: { ${params} } } as const;
export function init() { return { ticks: 0, x: 0, taps: 0 }; }
type Model = ReturnType<typeof init>;
export function update(m: Model, msg: Msg<typeof accepts>, u: UpdateTools<typeof accepts>): Model {
  if (msg.type === "pointer") return { ...m, taps: m.taps + 1 };
  if (msg.type !== "tick") return m;
  const p = u.params as { speed: number; winds?: boolean };
  const next = { ...m, ticks: m.ticks + 1, x: m.x + p.speed * (p.winds ? 2 : 1) };
  u.log("state " + JSON.stringify(next));
  return next;
}
export function draw(d: DrawTools<typeof accepts>, m: Model, p: { winds?: boolean }) {
  return [d.background("#f4f1e8"), d.rect(20, 180, 560, 40, { fill: p.winds ? "#9fc3d6" : "#e6d6a8" }), d.circle(30 + (m.x % 540), 200, 16, { fill: "#d6336c" })];
}`;
const SPEED = `speed: { type: "number", min: 0, max: 5, step: 1, default: 1, label: "Speed" }`;
const WINDS = `winds: { type: "boolean", default: false, label: "Winds" }, note: { type: "text", default: "", label: "Note", suggestions: ["calm", "storm"] }`;
const REPLY = "It doubles with the wind. See it [with the winds on](state:winds=true&speed=3&tick=120), [as it starts, at full speed](state:speed=5), or [the calm preset](state:preset=Calm). A whole run: [the tour](state:inputs=tour.json&tick=50), [the tour, faster](state:preset=Toured&tick=50&speed=2), and [playing on](state:inputs=tour.json&tick=30&play=true). Closer: [zoomed](state:view=100,50,2). A link is written `[words](state:winds=true)`.";
// An inputs file the agent wrote: the winds come on at tick 10, a press at tick 20, more speed at tick 40.
const TOUR = [{ tick: 10, type: "param", name: "winds", value: true }, { tick: 20, type: "mousedown", x: 300, y: 200 }, { tick: 40, type: "param", name: "speed", value: 3 }];

type Figure = { tick: number; paused: boolean; params: Record<string, unknown>; preset: string | null; version: string };
const until = (page: Page, test: string): Promise<unknown> =>
  page.waitForFunction(`(() => { const f = window.codapple.figure(); return f !== null && (${test}); })()`, undefined, { timeout: 15000 }).catch(async () => {
    assert.fail(`waited for ${test}; the figure is ${JSON.stringify(await page.evaluate(() => (window as unknown as { codapple: { figure: () => Figure | null } }).codapple.figure()))}`);
  });
const cli = (dir: string, args: string[]): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
};

let dir: string;
let served: Served;
let opened: Opened;

before(async () => {
  dir = join(realpathSync(mkdtempSync(join(tmpdir(), "codapple-links-"))), "work");
  initWork(dir, { kind: "picture", title: "State links", intention: "", width: 600, height: 400 });
  writeFileSync(join(dir, "figure.ts"), figureSource(`${SPEED}, ${WINDS}`));
  refreshManifest(dir);
  writeFileSync(join(dir, "tour.json"), JSON.stringify(TOUR));
  writeManifest(dir, { ...manifestAt(dir), moments: { ...manifestAt(dir).moments, Calm: { at: 29, params: { speed: 2 } }, Toured: { inputs: "tour.json", at: 29 } } });
  // The reply also links to the state the person sent their message on.
  const script = (t: { messages: { id: string; by: string }[] }) => [{ claim: true as const }, { say: `${REPLY} And [as you had it](state:message=${t.messages.findLast((m) => m.by === "person")?.id}).` }];
  served = await serve({ work: dir, port: 0, agent: "mock", dev: false, quiet: true, mock: { delayMs: 30, script } });
  opened = await open(served.url);
  await settled(opened.page);
});

after(async () => {
  await opened?.close();
  await served?.close();
});

test("a link the figure cannot take is refused as the agent writes it, with what would fit; render --state renders a link's state", () => {
  const bad = cli(dir, ["say", "try [this](state:wind=true&speed=9) or [that](state:preset=Storm)", "--thread", "chat"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /a state link in your message does not fit the figure, so nothing was sent/);
  assert.match(bad.out, /\[this\]\(state:wind=true&speed=9\): the figure has no param "wind" to set \(its params: speed, winds, note;/);
  assert.match(bad.out, /\[this\]\(state:wind=true&speed=9\): speed is 0 to 5, not 9/);
  assert.match(bad.out, /\[that\]\(state:preset=Storm\): there is no preset "Storm" \(the presets: start, Calm, Toured\)/);
  assert.equal(readJournal(dir).filter((e) => e.type === "message").length, 0, "nothing was written");
  // The state the first link of the reply names, headless: 120 ticks at speed 3 with the winds on.
  const out = execFileSync(process.execPath, [CLI, "render", "--state", "winds=true&speed=3&tick=120"], { cwd: dir, encoding: "utf8" });
  const transcript = /transcript: (.*)/.exec(out)?.[1] ?? assert.fail(out);
  const last = readFileSync(transcript, "utf8").split("\n").findLast((l) => l.includes("state {")) ?? assert.fail("no state line");
  assert.deepEqual(JSON.parse(last.slice(last.indexOf("{"))), { ticks: 120, x: 720, taps: 0 });
  assert.match(cli(dir, ["render", "--state", "speed=7"]).out, /--state speed=7: speed is 0 to 5, not 7/);
});

test("a link can name a whole run: an inputs file the agent wrote, checked line by line as it is linked, and rendered by --state", () => {
  const rendered = (state: string): unknown => {
    const out = execFileSync(process.execPath, [CLI, "render", "--state", state], { cwd: dir, encoding: "utf8" });
    const transcript = /transcript: (.*)/.exec(out)?.[1] ?? assert.fail(out);
    const last = readFileSync(transcript, "utf8").split("\n").findLast((l) => l.includes("state {")) ?? assert.fail("no state line");
    return JSON.parse(last.slice(last.indexOf("{")));
  };
  // 10 ticks at speed 1, 30 with the winds on (and a press at tick 20), 10 at speed 3 with them on.
  assert.deepEqual(rendered("inputs=tour.json&tick=50"), { ticks: 50, x: 10 + 60 + 60, taps: 1 });
  // A preset that has an inputs file, with a starting param of the link's and a later tick than the preset's own.
  assert.deepEqual(rendered("preset=Toured&tick=50&speed=2"), { ticks: 50, x: 20 + 120 + 60, taps: 1 });
  assert.deepEqual(rendered("preset=Toured"), { ticks: 30, x: 10 + 40, taps: 1 });
  // What the figure cannot replay is refused when the link is written, naming the file and the line.
  const missing = cli(dir, ["say", "see [it](state:inputs=nowhere.json)", "--thread", "chat"]);
  assert.match(missing.out, /\[it\]\(state:inputs=nowhere\.json\): there is no inputs file nowhere\.json beside figure\.ts/);
  writeFileSync(join(dir, "wrong.json"), JSON.stringify([{ tick: 3, type: "param", name: "winds", value: true }, { tick: 5, type: "param", name: "wind", value: true }]));
  const wrong = cli(dir, ["say", "see [it](state:inputs=wrong.json&tick=9)", "--thread", "chat"]);
  assert.match(wrong.out, /\[it\]\(state:inputs=wrong\.json&tick=9\): wrong\.json: .*input\[1\].*no declared param named "wind"/);
  writeFileSync(join(dir, "keys.json"), JSON.stringify([{ tick: 3, type: "keydown", key: "a" }]));
  assert.match(cli(dir, ["say", "see [it](state:inputs=keys.json)", "--thread", "chat"]).out, /keys\.json: .*not allowed by accepts/);
  assert.match(cli(dir, ["say", "see [it](state:inputs=../tour.json)", "--thread", "chat"]).out, /inputs names an inputs file beside figure\.ts/);
  assert.equal(readJournal(dir).filter((e) => e.type === "message").length, 0, "nothing was written");
});

test("the agent's reply shows its state links as buttons; clicking one starts the figure there, and the sidebar shows it", async () => {
  const { page } = opened;
  await page.locator("[data-time]").waitFor();
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "what does the wind do?" }, { key: "Enter" }]);
  const links = page.locator(".chat .message.by-agent .state-link");
  await links.nth(7).waitFor();
  assert.deepEqual(await links.allTextContents(), ["with the winds on", "as it starts, at full speed", "the calm preset", "the tour", "the tour, faster", "playing on", "zoomed", "as you had it"]);
  // A link written as code stays code.
  assert.equal(await page.locator(".chat .message.by-agent code").textContent(), "[words](state:winds=true)");
  assert.equal(await page.locator(".chat .message.by-agent code .state-link").count(), 0);
  // Buttons in the agent's message, not addresses, and nothing of the person's.
  assert.deepEqual(await links.first().evaluate((el) => [el.tagName, el.getAttribute("role"), el.getAttribute("tabindex"), el.getAttribute("href"), el.closest(".by-person") === null]), ["SPAN", "button", "0", null, true]);
  assert.equal(await page.locator(".chat .message.by-agent a[href^='state']").count(), 0);
  const places = async (): Promise<string> => JSON.stringify(await Promise.all([".toolbar [data-time]", ".toolbar [data-presets]", ".toolbar [data-params]", ".stage"].map(async (s) => page.locator(s).boundingBox())));
  const before = await places();
  await links.first().click();
  await until(page, "f.tick === 120 && f.paused && f.params.winds === true && f.params.speed === 3 && f.preset === null");
  // The sidebar is of that state.
  await page.locator(".time-bar .ticks").filter({ hasText: "tick 120 / 120" }).waitFor();
  assert.equal(await page.locator("[data-param=winds]").isChecked(), true);
  assert.equal(await page.locator(".param-value").first().textContent(), "3");
  assert.equal(await places(), before, "starting at a state moves nothing");
  // (A text param's suggestions are offered by its field in the sidebar.)
  assert.equal(await page.locator("[data-param=note]").getAttribute("list"), "param-suggestions-note");
  assert.deepEqual(await page.locator("datalist#param-suggestions-note option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value)), ["calm", "storm"]);
  if (SHOTS !== undefined) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, "state-links.png") });
  }
  // By the keyboard: Enter on the link presses it (and does not send a message). No tick: afresh at speed 5, playing.
  const messages = readJournal(dir).filter((e) => e.type === "message").length;
  await links.nth(1).focus();
  await page.keyboard.press("Enter");
  await until(page, "f.params.speed === 5 && f.params.winds === false && !f.paused && f.tick > 0 && f.tick < 100");
  assert.equal(readJournal(dir).filter((e) => e.type === "message").length, messages);
  // A preset by name: exactly that preset, as the Presets menu has it.
  await links.nth(2).click();
  await until(page, "f.preset === 'Calm' && f.tick === 30 && f.paused && f.params.speed === 2");
  assert.equal(await page.getByLabel("Preset", { exact: true }).inputValue(), "Calm");
  // A whole run: the agent's inputs file replayed to tick 50 (the winds came on at 10, the speed went up at 40).
  await links.nth(3).click();
  await until(page, "f.tick === 50 && f.paused && f.params.winds === true && f.params.speed === 3 && f.preset === null");
  // A preset with an inputs file, a starting param of the link's, and a later tick.
  await links.nth(2).click();
  await until(page, "f.preset === 'Calm'");
  await links.nth(4).click();
  await until(page, "f.tick === 50 && f.paused && f.params.winds === true && f.params.speed === 3 && f.preset === null");
  // Played on from tick 30 of the tour: the recorded change at tick 40 is not in the state linked, so the speed stays.
  await links.nth(5).click();
  await until(page, "!f.paused && f.tick > 45 && f.params.winds === true && f.params.speed === 1");
  // The state the person sent their message on, replayed.
  const sent = readJournal(dir).find((e) => e.type === "message" && e.by === "person");
  const had = (sent?.type === "message" ? sent.figure : undefined) ?? assert.fail("the message has no figure state");
  await links.nth(7).click();
  await until(page, `f.tick === ${had.tick} && f.paused && f.params.speed === 1 && f.params.winds === false`);
  // A view: the editor's view moves there, and the figure is as it starts.
  await links.nth(6).click();
  await page.waitForFunction(() => (window as unknown as { codapple: { model: () => { view: { scale: number } } } }).codapple.model().view.scale === 2);
});

test("after the figure changes, a link that no longer applies starts nothing and says why", async () => {
  const { page } = opened;
  const was = ((await page.evaluate(() => (window as unknown as { codapple: { figure: () => Figure | null } }).codapple.figure())) ?? assert.fail("no figure")).version;
  // The agent's next figure has no winds param, and the Calm preset is gone.
  writeFileSync(join(dir, "figure.ts"), figureSource(SPEED));
  const { Calm: _calm, Toured: _toured, ...moments } = manifestAt(dir).moments ?? {};
  writeManifest(dir, { ...manifestAt(dir), moments });
  refreshManifest(dir);
  await until(page, `f.version !== ${JSON.stringify(was)} && f.params.winds === undefined`);
  await page.locator(".time-bar .play").click();
  await until(page, "f.paused");
  const at = await page.evaluate(() => (window as unknown as { codapple: { figure: () => Figure } }).codapple.figure());
  const links = page.locator(".chat .message.by-agent .state-link");
  await links.first().click();
  await page.locator(".topbar .toast").filter({ hasText: 'That state no longer applies to the figure: the figure has no param "winds" to set (its params: speed' }).waitFor();
  await links.nth(2).click();
  await page.locator(".topbar .toast").filter({ hasText: 'there is no preset "Calm"' }).waitFor();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { codapple: { figure: () => Figure } }).codapple.figure()), at, "the figure is as it was");
  // One that still applies works on the new figure.
  await links.nth(1).click();
  await until(page, "f.params.speed === 5 && !f.paused");
});
