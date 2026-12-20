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
  assert.equal(await page.locator(".dapple-toolbar").count(), 0);
  await page.locator(".figure-layer:not(.incoming) .dapple-svg svg").first().waitFor();
  const firstVersion = await page.evaluate(() => (window as unknown as { codapple: { model: () => { work: { figure: { version: string } } } } }).codapple.model().work.figure.version);
  const point = tool({ mode: "mark", shape: "point" });
  assert.equal(await page.locator(point + ".on").count(), 1);
  // Neither an error lying over the sheet nor the gutter around it is drawing space.
  await page.locator(".stage").evaluate(el => el.insertAdjacentHTML("beforeend", '<details class="figure-error"><summary>Build error</summary>Details</details>'));
  await page.locator(".figure-error summary").click();
  assert.equal(await page.locator(".figure-error[open]").count(), 1);
  await page.locator(".figure-error").evaluate(el => el.remove());
  await page.locator(".stage").click({ position: { x: 1, y: 1 } });
  assert.equal(await page.locator(".composer .chip").count(), 0);
  const steps: Step[] = [
    { clickOn: tool({ mode: "paint", layer: "land", erase: false }) },
    { drag: [[300, 300], [500, 260], [640, 420], [400, 580], [300, 300]] },
    { clickOn: "[data-segment='0']" },
    { type: "A castle " },
    { clickOn: point },
  ];
  await drive(page, steps);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-segment")), "0");
  await drive(page, [
    { click: [450, 420] },
    { type: "on the hill" },
    { clickOn: "button.send" },
  ]);
  // The agent answers in the one conversation and finishes: no "working" badge, an agent message.
  await page.waitForFunction(() => document.querySelector(".chat .message.by-agent") !== null && document.querySelector(".chat .badge") === null, undefined, { timeout: 20000 });
  await page.locator(".figure-layer:not(.incoming, .stale) .dapple-svg text").filter({ hasText: "mock agent:" }).first().waitFor();
  if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "loop-done.png") });

  const [t] = await threadStates(page);
  assert.equal(t?.state, "done");

  // On disk: painting made no commit (the stroke is in the message), and done committed the agent's figure change.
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

  // The page rebuilt the figure the agent changed.
  await page.waitForFunction((v) => (window as unknown as { codapple: { model: () => { work: { figure: { version: string } } } } }).codapple.model().work.figure.version !== v, firstVersion);
  assert.match(readFileSync(join(work, "figure.ts"), "utf8"), /MOCK_CAPTION/);
});

test("a second message goes to the same conversation, and the agent takes it again", async () => {
  const page = opened.page;
  await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "make it **bigger**" }, { key: "Shift+Enter" }, { type: "please" }, { key: "Enter" }, { type: "Next idea" }]);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-segment")), "0");
  assert.equal(await page.locator("[data-segment='0']").textContent(), "Next idea");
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
  const subjects = new Set([await page.locator(".scrubber .subject").innerText()]);
  for (let i = 1; i < count; i++) {
    await drive(page, [{ clickOn: ".scrubber button[title^='Older']" }]);
    await page.waitForFunction(pos => document.querySelector<HTMLInputElement>(".scrubber input")?.valueAsNumber === pos, count - 1 - i);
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
  const voiceOpened = await open(voiceServed.url, { audio: wav }).catch(async error => {
    await voiceServed.close();
    throw error;
  });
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

test("a button and pointer release wake the mount, its preset starts it live, and a message remembers it", async () => {
  const { writeFileSync } = await import("node:fs");
  const { refreshManifest, manifestAt } = await import("../../src/node/figure.js");
  const { readJournal } = await import("../../src/node/work.js");
  const dir = newWork();
  writeFileSync(join(dir, "figure.ts"), `import type { DrawTools, Msg, Wake, UpdateTools } from "@ianb/dapple";
export const size = { width: 500, height: 300 };
export const accepts = { time: "request", keys: ["r"], pointer: ["up"], params: { light: { type: "button", label: "Light" } } } as const;
export function init() { return { left: 0, lit: false }; }
type Model = ReturnType<typeof init>;
export function update(m: Model, msg: Msg<typeof accepts>, u: UpdateTools<typeof accepts>) {
  if (msg.type === "tick") return { ...m, left: m.left - 1 };
  if (msg.type === "pointer" && msg.cancelled) return m;
  u.handled("light");
  return { left: 8, lit: !m.lit };
}
export function summary(m: Model) { return { lit: m.lit }; }
export function wake(m: Model): Wake { return m.left ? "next" : "never"; }
export function draw(d: DrawTools<typeof accepts>, m: Model) {
  return [d.background("#fafafa"), d.circle(250, 150, 40 + m.left, { fill: m.lit ? "gold" : "gray" })];
}`);
  refreshManifest(dir);
  const server = await serve({ work: dir, port: 0, dev: false, agent: "external", quiet: true });
  const browser = await open(server.url).catch(async error => {
    await server.close();
    throw error;
  });
  try {
    const { page } = browser;
    await settled(page);
    await page.locator(".toolbar .figure-controls [data-time]").waitFor();
    assert.equal(await page.locator(".dapple-toolbar, .dapple-params").count(), 0);
    await page.getByText("up · keys: r", { exact: true }).waitFor();
    await page.getByText("At rest", { exact: true }).waitFor();
    // The figure's button is in the sidebar, with the tools.
    await page.locator(".toolbar [data-param=light]").click();
    await page.locator(".figure-controls output").filter({ hasText: "true" }).waitFor();
    await page.getByText("At rest", { exact: true }).waitFor();
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "light-live.png") });
    await page.locator(".preset-name").fill("Lit");
    await page.locator(".preset-save").click();
    const live = (): Promise<{ preset: string | null; tick: number } | null> => page.evaluate(() => (window as unknown as { codapple: { figure: () => { preset: string | null; tick: number } | null } }).codapple.figure());
    await page.waitForFunction(() => (window as unknown as { codapple: { figure: () => { preset: string | null } | null } }).codapple.figure()?.preset === "Lit");
    const moment = manifestAt(dir).moments!.Lit!;
    assert.ok(moment.at! >= 7);
    assert.match(readFileSync(join(dir, moment.inputs!), "utf8"), /"button"/);
    // The preset is the live figure, at the saved tick: no snapshot image.
    assert.equal(await page.locator(".figure-layer img").count(), 0);
    assert.equal((await live())?.tick, moment.at! + 1);
    assert.equal(await page.getByLabel("Preset", { exact: true }).inputValue(), "Lit");
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, "light-preset.png") });
    await drive(page, [{ clickOn: "[data-segment='0']" }, { type: "Like this" }, { key: "Enter" }]);
    await page.locator(".chat .message.by-person").waitFor();
    const latest = readJournal(dir).findLast(e => e.type === "message");
    assert.equal(latest?.figure?.preset, "Lit");
    await page.getByLabel("Preset", { exact: true }).selectOption({ value: "@start" });
    await page.waitForFunction(() => {
      const f = (window as unknown as { codapple: { figure: () => { preset: string | null; tick: number } | null } }).codapple.figure();
      return f !== null && f.preset === null && f.tick === 0;
    });
    // The view re-renders on the next animation frame: wait for use mode before the click.
    await drive(page, [{ clickOn: tool({ mode: "pan" }) }, { waitFor: ".stage.use .dapple-canvas" }, { click: [250, 150] }]);
    await page.locator(".figure-controls output").filter({ hasText: "true" }).waitFor();
  } finally {
    await browser.close();
    await server.close();
  }
});

test("streaming speech keeps the latest words visible as the composer fills", async () => {
  const page = opened.page;
  await page.click("button.mic");
  try {
    await page.waitForSelector("button.mic.on");
    const box = page.locator(".composer .segments");
    for (const [final, interim] of [["a long phrase ".repeat(60), "first"], ["a long phrase ".repeat(60), "more words ".repeat(60)], ["confirmed ".repeat(200), "last"]]) {
      await page.evaluate(([final, interim]) => {
        const app = (window as unknown as { codapple: { dispatch: (msg: unknown) => void } }).codapple;
        app.dispatch({ type: "voiceLive", final, interim });
      }, [final, interim]);
      await settled(page);
      const { scrollTop, remaining } = await box.evaluate(el => ({
        scrollTop: el.scrollTop, remaining: el.scrollHeight - el.clientHeight - el.scrollTop,
      }));
      assert.ok(scrollTop > 0 && remaining <= 1, JSON.stringify({ scrollTop, remaining }));
    }
  } finally {
    await page.evaluate(() => (window as unknown as { codapple: { dispatch: (msg: unknown) => void } }).codapple.dispatch({ type: "voiceCancel" }));
  }
});

test("paste keeps plain text and line breaks at the caret without rich formatting", async () => {
  const page = opened.page;
  const text = page.locator(".composer .seg-text").last();
  await text.fill("before after");
  await text.evaluate(el => {
    const source = document.createElement("div");
    source.innerHTML = '<b style="color:red">one</b><br><a href="/two">two</a>';
    document.body.append(source);
    getSelection()!.selectAllChildren(source);
    if (!document.execCommand("copy")) throw new Error("Could not copy formatted text");
    source.remove();
    el.focus();
    getSelection()!.collapse(el.firstChild!, 7);
  });
  await page.keyboard.press("ControlOrMeta+v");
  await page.keyboard.type("! ");
  assert.equal(await text.textContent(), "before one\ntwo! after");
  assert.equal(await text.locator("b, a, span, [style]").count(), 0);
  await text.fill("");
});

test("paste places a numbered image at the caret and sends the reference", async () => {
  const page = opened.page;
  await page.keyboard.press("Escape");
  const box = page.locator(".composer");
  await box.locator(".seg-text").last().fill("");
  await page.keyboard.type("Look here");
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await box.locator(".seg-text").last().evaluate(async el => {
    const canvas = document.createElement("canvas");
    canvas.width = 140;
    canvas.height = 80;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "teal";
    ctx.fillRect(0, 0, 140, 80);
    const data = new DataTransfer();
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!)));
    data.items.add(new File([blob], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await page.keyboard.type("right ");
  const n = await box.locator(".references b").innerText();
  assert.match(n, /^\d+$/);
  assert.ok((await box.locator(".chip").last().innerText()).includes(n + " image"));
  assert.deepEqual(await box.locator(".seg-text").allTextContents(), ["Look", " right here"]);
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>(".composer .references img")?.naturalWidth === 140);
  if (SHOTS) await box.screenshot({ path: join(SHOTS, "paste.png") });
  await page.keyboard.press("Enter");
  const img = page.locator(".message .references img").last();
  await img.waitFor();
  const src = await img.getAttribute("src");
  assert.match(src!, /assets\/paste-.*\.png/);
  assert.ok(existsSync(join(work, "assets", src!.split("/").pop()!)));
  const text = execFileSync(process.execPath, [join(process.cwd(), "bin/codapple.js"), "thread", "chat"], { cwd: work, encoding: "utf8" });
  assert.ok(text.includes("[" + n + "]{image assets/" + src!.split("/").pop() + "}"));
  await img.evaluate(el => (el as HTMLImageElement).decode());
  assert.equal(await img.evaluate(el => (el as HTMLImageElement).naturalWidth), 140);
});

test("successive points use the live caret across text nodes or append after blur", async () => {
  const page = opened.page;
  const text = page.locator(".composer .seg-text");
  await page.click(tool({ mode: "mark", shape: "point" }));
  await text.last().fill("Look");
  await page.keyboard.press("End");
  const point = () => drive(page, [{ click: [310, 325] }]);
  await point();
  await page.keyboard.type("here too");
  // A browser can put the typed suffix in another text node, for
  // instance after a spelling correction or a formatted paste.
  await text.last().evaluate(el => {
    const suffix = (el.firstChild as Text).splitText(5);
    getSelection()!.collapse(suffix, suffix.length);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await point();
  assert.equal((await text.allTextContents())[1], " here too");
  await page.keyboard.type("last word");
  await text.last().evaluate(el => getSelection()!.collapse(el.firstChild!, 5));
  await point();
  assert.deepEqual((await text.allTextContents()).slice(-2), [" last", " word"]);
  await text.last().evaluate(el => el.blur());
  await point();
  assert.deepEqual((await text.allTextContents()).slice(-2), [" word", " "]);
});

test("network retry replaces the busy moon until activity resumes", async () => {
  const page = opened.page;
  const status = (waiting: boolean) => page.evaluate(wait => {
    const app = (window as unknown as { codapple: { dispatch: (msg: unknown) => void } }).codapple;
    app.dispatch({ type: "server", event: { type: "agent", agent: { adapter: "codex", running: true, ...(wait ? { networkSince: Date.now() } : { detail: "writing figure.ts" }) } } });
  }, waiting);
  await status(true);
  await page.locator(".network-wait").waitFor({ timeout: 3000 });
  assert.match(await page.title(), /Agent reconnecting/);
  await status(false);
  await page.locator(".network-wait").waitFor({ state: "detached", timeout: 3000 });
  assert.match(await page.title(), /^[🌑🌒🌓🌔🌕🌖🌗🌘]/u);
});

test("blank space after a paragraph keeps typing and new points on that line", async (t) => {
  const page = await opened.page.context().newPage();
  t.after(() => page.close());
  await page.goto(served.url);
  await settled(page);
  const text = page.locator(".composer .seg-text");
  await page.click(tool({ mode: "mark", shape: "point" }));
  const point = () => drive(page, [{ click: [310, 325] }]);
  await text.last().click();
  for (const phrase of ["knees", "glow", "shimmering?", "ear and hair"]) {
    await point();
    await page.keyboard.type(phrase);
    if (phrase === "glow" || phrase === "shimmering?") {
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.press("Shift+Enter");
    }
  }
  const last = await text.last().textContent();
  assert.equal(last?.trim(), "ear and hair");
  const click = await text.nth(3).evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = range.getClientRects()[0]!;
    return { x: el.parentElement!.getBoundingClientRect().right - 18, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(click.x, click.y);
  await page.keyboard.type(" yes");
  assert.equal((await text.allTextContents())[3], " shimmering? yes\n\n");
  await point();
  assert.deepEqual((await text.allTextContents()).slice(-3), [" shimmering? yes", " \n\n", last]);
});
