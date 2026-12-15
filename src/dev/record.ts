// Recording a session for a demo film: a headless Chrome acts as the person
// (a drawn cursor, typing at a person's pace) on a real server with a real
// agent, and every frame the page paints is kept with its time. `film` then
// cuts the frames into a video: the person's parts at their own pace, and
// each wait for the agent run fast, with the clock the page showed during it.
// `codapple dev record <storyboard.json> --out <dir>`, `codapple dev film <dir>`.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import type { Vec2 } from "../shared/journal.js";
import { screenPoint } from "./drive.js";

export type Beat =
  /** Words along the bottom of the film until the next caption; "" clears them. */
  | { caption: string }
  | { tool: object }
  /** A stroke through work points, drawn over `ms`. */
  | { drag: Vec2[]; ms?: number }
  | { click: Vec2 }
  /** Move the mouse to a work point without pressing. */
  | { move: Vec2 }
  /** Zoom about a work point with the wheel until the view is `zoom` times the fitted one. */
  | { zoom: number; at: Vec2 }
  | { clickOn: string }
  | { type: string }
  | { key: string }
  | { pause: number }
  /** Wait for the agent to finish its turn; the film runs this part fast. */
  | { agent: true; timeoutMin?: number };

export type Storyboard = { title: string; kind: string; width: number; height: number; beats: Beat[] };

type Frame = { t: number; file: string };
type Span = { from: number; to: number };
export type Timeline = { width: number; height: number; frames: Frame[]; waits: Span[] };

/** A cursor and a caption bar in the page, outside the app: headless Chrome draws neither a pointer nor titles. */
const STAGE_DRESSING = `(() => {
  const cursor = document.createElement("div");
  cursor.id = "film-cursor";
  cursor.innerHTML = '<svg width="22" height="30" viewBox="0 0 22 30"><path d="M2 2 L2 24 L8 18.5 L12 28 L15.5 26.5 L11.5 17.5 L20 17.5 Z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  cursor.style.cssText = "position:fixed;left:0;top:0;z-index:100000;pointer-events:none;transform:translate(-100px,-100px);filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))";
  const ring = document.createElement("div");
  ring.style.cssText = "position:fixed;left:0;top:0;z-index:99999;pointer-events:none;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:rgba(232,120,40,.35);opacity:0;transition:opacity .25s";
  const caption = document.createElement("div");
  caption.id = "film-caption";
  caption.style.cssText = "position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:100001;pointer-events:none;font:600 19px/1.3 system-ui,sans-serif;color:#fff;background:rgba(24,28,40,.88);padding:9px 18px;border-radius:10px;max-width:70vw;text-align:center;opacity:0;transition:opacity .3s;font-variant-numeric:tabular-nums";
  document.documentElement.append(ring, cursor, caption);
  const at = (e) => { cursor.style.transform = "translate(" + (e.clientX - 2) + "px," + (e.clientY - 2) + "px)"; ring.style.transform = "translate(" + e.clientX + "px," + e.clientY + "px)"; };
  addEventListener("pointermove", at, true);
  addEventListener("pointerdown", (e) => { at(e); ring.style.opacity = "1"; }, true);
  addEventListener("pointerup", () => { ring.style.opacity = "0"; }, true);
  window.filmCaption = (text) => { caption.textContent = text; caption.style.opacity = text === "" ? "0" : "1"; };
})()`;

const sleep = (page: Page, ms: number): Promise<void> => page.waitForTimeout(ms);

/** The mouse, moved from where it is to a screen point the way a hand does: eased, in small steps. */
function hand(page: Page): { to: (p: Vec2, ms?: number) => Promise<void> } {
  let at: Vec2 = [640, 400];
  return {
    to: async (p, ms = 450) => {
      const steps = Math.max(6, Math.round(ms / 16));
      for (let i = 1; i <= steps; i++) {
        const k = i / steps;
        const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
        await page.mouse.move(at[0] + (p[0] - at[0]) * e, at[1] + (p[1] - at[1]) * e);
        await sleep(page, 16);
      }
      at = p;
    },
  };
}

async function agentTurn(page: Page, timeoutMin: number): Promise<void> {
  const count = (): Promise<number> => page.evaluate(() => document.querySelectorAll(".chat .message.by-agent").length);
  const before = await count();
  const started = Date.now();
  const clock = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    void page.evaluate((text) => (window as unknown as { filmCaption: (t: string) => void }).filmCaption(text), `The agent is drawing · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`).catch(() => {});
  }, 1000);
  try {
    await page.waitForFunction((n) => document.querySelectorAll(".chat .message.by-agent").length > n && document.querySelector(".chat .badge") === null && document.querySelector(".agent-line .dot.busy") === null, before, { timeout: timeoutMin * 60_000, polling: 500 });
  } finally {
    clearInterval(clock);
  }
}

/** Act the storyboard on an open page, keeping every painted frame under `out/frames`. */
export async function record(page: Page, board: Storyboard, out: string): Promise<Timeline> {
  mkdirSync(join(out, "frames"), { recursive: true });
  await page.evaluate(STAGE_DRESSING);
  const size = page.viewportSize()!;
  const timeline: Timeline = { width: size.width, height: size.height, frames: [], waits: [] };
  const cdp: CDPSession = await page.context().newCDPSession(page);
  let waiting = false;
  let lastKept = 0;
  cdp.on("Page.screencastFrame", (f) => {
    void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
    const t = (f.metadata.timestamp ?? Date.now() / 1000) * 1000;
    // A wait is minutes long and the page keeps moving in it: a frame a second is plenty for a part shown fast.
    if (waiting && t - lastKept < 1000) return;
    lastKept = t;
    const file = `frames/${String(timeline.frames.length).padStart(6, "0")}.jpg`;
    writeFileSync(join(out, file), Buffer.from(f.data, "base64"));
    timeline.frames.push({ t, file });
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1 });
  const mouse = hand(page);
  const caption = (text: string): Promise<void> => page.evaluate((t) => (window as unknown as { filmCaption: (t: string) => void }).filmCaption(t), text);
  const now = (): number => timeline.frames.at(-1)?.t ?? 0;
  try {
    await sleep(page, 800);
    for (const beat of board.beats) {
      if ("caption" in beat) await caption(beat.caption);
      else if ("tool" in beat) {
        const box = await page.locator(`[data-tool='${JSON.stringify(beat.tool)}']`).boundingBox();
        if (box === null) throw new Error(`no tool ${JSON.stringify(beat.tool)}`);
        await mouse.to([box.x + box.width / 2, box.y + box.height / 2]);
        await page.mouse.down();
        await sleep(page, 70);
        await page.mouse.up();
      } else if ("drag" in beat) {
        const pts = await Promise.all(beat.drag.map((p) => screenPoint(page, p)));
        await mouse.to(pts[0]!);
        await page.mouse.down();
        const each = (beat.ms ?? 900) / Math.max(1, pts.length - 1);
        for (const p of pts.slice(1)) await mouse.to(p, each);
        await page.mouse.up();
      } else if ("click" in beat) {
        await mouse.to(await screenPoint(page, beat.click));
        await page.mouse.down();
        await sleep(page, 90);
        await page.mouse.up();
      } else if ("move" in beat) {
        await mouse.to(await screenPoint(page, beat.move), 250);
      } else if ("zoom" in beat) {
        await mouse.to(await screenPoint(page, beat.at));
        const scale = (): Promise<number> => page.evaluate(() => (window as unknown as { codapple: { model: () => { view: { scale: number } } } }).codapple.model().view.scale);
        const target = (await scale()) * beat.zoom;
        await page.keyboard.down("Control");
        for (let i = 0; i < 200 && (await scale()) < target; i++) {
          await page.mouse.wheel(0, -3);
          await sleep(page, 16);
        }
        await page.keyboard.up("Control");
      } else if ("clickOn" in beat) {
        const box = await page.locator(beat.clickOn).first().boundingBox();
        if (box === null) throw new Error(`nothing matches ${beat.clickOn}`);
        await mouse.to([box.x + box.width / 2, box.y + box.height / 2]);
        await page.mouse.down();
        await sleep(page, 90);
        await page.mouse.up();
      } else if ("type" in beat) await page.keyboard.type(beat.type, { delay: 42 });
      else if ("key" in beat) await page.keyboard.press(beat.key);
      else if ("pause" in beat) await sleep(page, beat.pause);
      else {
        const from = now();
        waiting = true;
        await agentTurn(page, beat.timeoutMin ?? 30);
        waiting = false;
        await caption("");
        await sleep(page, 400);
        timeline.waits.push({ from, to: now() });
      }
      writeFileSync(join(out, "timeline.json"), JSON.stringify(timeline));
    }
    await sleep(page, 1500);
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => {});
    writeFileSync(join(out, "timeline.json"), JSON.stringify(timeline));
  }
  return timeline;
}

export type FilmOptions = { width: number; /** The longest a still moment is held, in seconds. */ hold: number; /** How long each wait for the agent lasts in the film, in seconds. */ wait: number; /** The last frame is held this long, in seconds. */ end: number };

/** Cut the recorded frames into `film.mp4` and `poster.jpg` beside them. */
export function film(dir: string, o: FilmOptions): { seconds: number; files: string[] } {
  const timeline = JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8")) as Timeline;
  const { frames, waits } = timeline;
  if (frames.length < 2) throw new Error("the recording has fewer than two frames");
  const inWait = (t: number): Span | undefined => waits.find((w) => t >= w.from && t < w.to);
  const lines: string[] = ["ffconcat version 1.0"];
  let seconds = 0;
  frames.forEach((f, i) => {
    const next = frames[i + 1];
    const w = inWait(f.t);
    const real = next === undefined ? o.end : (next.t - f.t) / 1000;
    const shown = next === undefined ? o.end : w !== undefined ? real * (o.wait / ((w.to - w.from) / 1000)) : Math.min(real, o.hold);
    lines.push(`file '${f.file}'`, `duration ${shown.toFixed(4)}`);
    seconds += shown;
  });
  // The concat demuxer reads the last file's duration only when the file is named again.
  lines.push(`file '${frames.at(-1)!.file}'`);
  writeFileSync(join(dir, "film.ffconcat"), lines.join("\n") + "\n");
  const scale = `fps=30,scale=${o.width}:-2:flags=lanczos`;
  const run = (args: string[]): void => void execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", "film.ffconcat", ...args], { cwd: dir, stdio: "inherit" });
  run(["-vf", `${scale},format=yuv420p`, "-c:v", "libx264", "-crf", "27", "-preset", "slow", "-movflags", "+faststart", "-an", "film.mp4"]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", frames.at(-1)!.file, "-vf", `scale=${o.width}:-2:flags=lanczos`, "-q:v", "4", "poster.jpg"], { cwd: dir, stdio: "inherit" });
  return { seconds, files: ["film.mp4", "poster.jpg"].map((f) => join(dir, f)) };
}
