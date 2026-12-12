// The whole loop, as a person and an agent would run it: a real server on a
// temporary work, the mock agent acting through real `codapple` commands, and
// a headless Chrome acting as the person (real mouse and keyboard). Slower
// than the unit tests (a few seconds each): `pnpm test:e2e`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { initWork } from "../../src/node/work.js";
import { serve } from "../../src/server/main.js";
import type { Served } from "../../src/server/main.js";
import { open, settled } from "../../src/dev/browser.js";
import type { Opened } from "../../src/dev/browser.js";
import { drive } from "../../src/dev/drive.js";
import type { Step } from "../../src/dev/drive.js";

const SHOTS = process.env["CODAPPLE_SHOTS"];

function newWork(intention = ""): string {
  const dir = join(mkdtempSync(join(tmpdir(), "codapple-e2e-")), "work");
  initWork(dir, { kind: "map", title: "E2E map", intention, width: 1200, height: 860 });
  return dir;
}

type Thread = { id: string; state: string; messages: { by: string }[] };

async function threadStates(page: Page): Promise<Thread[]> {
  return page.evaluate(() => {
    const m = (window as unknown as { codapple: { model: () => { work: { entries: { type: string; thread?: string; to?: string; by?: string }[] } } } }).codapple.model();
    const out = new Map<string, Thread>();
    for (const e of m.work.entries) {
      if (e.thread === undefined) continue;
      const t = out.get(e.thread) ?? { id: e.thread, state: "open", messages: [] };
      if (e.type === "message") t.messages.push({ by: e.by ?? "" });
      if (e.type === "state" && e.to !== undefined) t.state = e.to;
      out.set(e.thread, t);
    }
    return [...out.values()];
  });
}

const tool = (t: object): string => `[data-tool='${JSON.stringify(t)}']`;

let served: Served;
let opened: Opened;
let work: string;

before(async () => {
  work = newWork();
  served = await serve({ work, port: 0, agent: "mock", dev: false, quiet: true, mock: { delayMs: 30 } });
  opened = await open(served.url);
  await settled(opened.page);
});

after(async () => {
  await opened?.close();
  await served?.close();
});

test("paint, point and type; the mock agent answers; the drawing updates", async () => {
  const page = opened.page;
  const firstVersion = await page.evaluate(() => (window as unknown as { codapple: { model: () => { work: { sketch: { version: string } } } } }).codapple.model().work.sketch.version);
  const steps: Step[] = [
    { drag: [[300, 300], [500, 260], [640, 420], [400, 580], [300, 300]] },
    { clickOn: tool({ mode: "mark", shape: "point" }) },
    { clickOn: "[data-segment='0']" },
    { type: "A castle " },
    { click: [450, 420] },
    { wait: 100 },
    { type: "on the hill" },
    { clickOn: "button.send" },
  ];
  await drive(page, steps);
  // The agent answers in the one conversation and finishes: no "working" badge, an agent message.
  await page.waitForFunction(() => document.querySelector(".chat .message.by-agent") !== null && document.querySelector(".chat .badge") === null, undefined, { timeout: 20000 });
  if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "loop-done.png") });

  const [t] = await threadStates(page);
  assert.equal(t?.state, "done");

  // On disk: painting made no commit (the stroke is in the message), and done committed the agent's sketch change.
  const log = execFileSync("git", ["log", "--format=%s"], { cwd: work, encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(log.length, 2, log.join("\n"));
  assert.match(log.at(-1)!, /^init/);
  assert.match(log[0]!, /^captioned the picture/);
  const journal = readFileSync(join(work, "journal.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; parts?: unknown[]; marks?: { shape: { kind: string; layer?: string } }[] });
  assert.ok(!journal.some((e) => e.type === "paint"));
  const message = journal.find((e) => e.type === "message")!;
  // The stroke went in first, at the end; the point went in at the caret, after "A castle".
  assert.deepEqual(
    (message.parts as { text?: string; mark?: string }[]).map((p) => (p.text !== undefined ? p.text.trim() : "mark")).filter((x) => x !== ""),
    ["A castle", "mark", "on the hill", "mark"],
  );
  assert.deepEqual(message.marks?.map((k) => `${k.shape.kind}${k.shape.layer === undefined ? "" : ` ${k.shape.layer}`}`), ["paint land", "point"]);

  // The page rebuilt the sketch the agent changed.
  await page.waitForFunction((v) => (window as unknown as { codapple: { model: () => { work: { sketch: { version: string } } } } }).codapple.model().work.sketch.version !== v, firstVersion);
  assert.match(readFileSync(join(work, "sketch-tea.ts"), "utf8"), /MOCK_CAPTION/);
});

test("a second message goes to the same conversation, and the agent takes it again", async () => {
  const page = opened.page;
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "make it **bigger**" }, { key: "Shift+Enter" }, { type: "please" }, { key: "Enter" }]);
  await page.waitForFunction(() => document.querySelectorAll(".chat .message.by-agent").length >= 2 && document.querySelector(".chat .badge") === null, undefined, { timeout: 20000 });
  const [t, ...rest] = await threadStates(page);
  assert.equal(rest.length, 0);
  assert.deepEqual(t?.messages.map((m) => m.by), ["person", "agent", "person", "agent"]);
  // The person's line break shows as typed (their text is not Markdown).
  const typed = await page.evaluate(() => [...document.querySelectorAll(".chat .message .typed")].map((e) => (e as HTMLElement).innerText).at(-1));
  assert.equal(typed, "make it **bigger**\nplease");
});

test("the page's state can be asked for, and survives a reload", async () => {
  const page = opened.page;
  const state = (await served.askPage("state")) as { tool: unknown; work: { info: { title: string } } };
  assert.equal(state.work.info.title, "E2E map");
  await drive(page, [{ clickOn: tool({ mode: "paint", layer: "mountains", erase: false }) }]);
  await page.reload();
  await settled(page);
  const toolAfter = await page.evaluate(() => (window as unknown as { codapple: { model: () => { tool: unknown } } }).codapple.model().tool);
  assert.deepEqual(toolAfter, { mode: "paint", layer: "mountains", erase: false });
});

test("history: stepping through commits moves nothing but the picture", async () => {
  const page = opened.page;
  const boxes = async (): Promise<string> =>
    page.evaluate(() =>
      [".scrubber", ".back-to-now", ".scrubber button[title^='Older']", ".scrubber input"]
        .map((q) => {
          const r = document.querySelector(q)!.getBoundingClientRect();
          return `${q}: ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
        })
        .join("; "),
    );
  await drive(page, [{ clickOn: "button.history-enter" }]);
  const count = await page.evaluate(() => (window as unknown as { codapple: { model: () => { work: { history: unknown[] } } } }).codapple.model().work.history.length);
  assert.ok(count >= 3, `${count} commits`);
  const first = await boxes();
  const subjects = new Set<string>();
  for (let i = 1; i < count; i++) {
    await drive(page, [{ clickOn: ".scrubber button[title^='Older']" }]);
    subjects.add(await page.locator(".scrubber .subject").innerText());
    assert.equal(await boxes(), first, `after ${i} steps`);
  }
  assert.ok(subjects.size >= 2, "the commits' texts differ, so a reflow would show");
  await drive(page, [{ clickOn: ".back-to-now" }]);
  await page.waitForSelector(".scrubber", { state: "detached", timeout: 5000 });
  assert.equal(await page.evaluate(() => (window as unknown as { codapple: { model: () => { past: unknown } } }).codapple.model().past), null);
});

test("talk, point and paint: the recording is transcribed, the point set among the words, the stroke a span", { skip: !existsSync("/usr/bin/say") && "needs macOS say" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "codapple-voice-"));
  const aiff = join(dir, "speech.aiff");
  const wav = join(dir, "speech.wav");
  execFileSync("say", ["-o", aiff, "Put a castle here and a road down to the sea."]);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", aiff, "-ar", "48000", "-ac", "1", wav]);
  const voiceWork = newWork();
  const voiceServed = await serve({ work: voiceWork, port: 0, agent: "external", dev: false, quiet: true });
  const voiceOpened = await open(voiceServed.url, { audio: wav });
  try {
    const page = voiceOpened.page;
    await settled(page);
    await drive(page, [
      { clickOn: tool({ mode: "mark", shape: "point" }) },
      { clickOn: "button.mic" },
      { wait: 1200 },
      { click: [600, 400] },
      // Painting while "a road down to the sea" is said.
      { clickOn: tool({ mode: "paint", layer: "water", erase: false }) },
      { drag: [[600, 420], [700, 500], [800, 600], [900, 700]], ms: 1200 },
      { wait: 1200 },
      { clickOn: "button.mic.on" },
    ]);
    await page.waitForFunction(() => (window as unknown as { codapple: { model: () => { composer: { recording: unknown; speech: unknown } } } }).codapple.model().composer.speech !== null, undefined, { timeout: 30000 });
    const composer = await page.evaluate(() => (window as unknown as { codapple: { model: () => { composer: { segments: { text?: string; mark?: string; end?: string }[]; marks: { id: string; shape: { kind: string } }[]; speech: { stt: string } } } } }).codapple.model().composer);
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "voice-composed.png") });
    const text = composer.segments.map((s) => s.text ?? (s.end !== undefined ? "[/]" : "[mark]")).join("");
    assert.match(composer.speech.stt, /parakeet|whisper/);
    assert.match(text.toLowerCase(), /castle/);
    assert.deepEqual(composer.marks.map((k) => k.shape.kind), ["point", "paint"], text);
    // The stroke went on long enough for words to be said inside it.
    assert.ok(composer.segments.some((s) => s.end !== undefined), text);
    console.log(`composed: ${text} (${composer.speech.stt})`);
  } finally {
    await voiceOpened.close();
    await voiceServed.close();
  }
});
