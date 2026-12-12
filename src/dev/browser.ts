// A headless Chrome for development tools and tests: Chrome for Testing (as
// agent-browser installs it, the same one dapple's perf tool uses) through
// playwright-core, with WebGPU on (the agent's drawing runs on it) and a fake
// microphone that plays a given audio file, so voice can be tested too.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import type { Browser, ConsoleMessage, Page } from "playwright-core";

export function findChrome(): string {
  const named = process.env["CODAPPLE_CHROME"];
  if (named !== undefined && named !== "") return named;
  const dir = join(homedir(), ".agent-browser/browsers");
  const testing = existsSync(dir)
    ? readdirSync(dir)
        .filter((d) => d.startsWith("chrome-"))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((d) => join(dir, d, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"))
        .find((p) => existsSync(p))
    : undefined;
  const found = testing ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p));
  if (found === undefined) throw new Error("no Chrome found; set CODAPPLE_CHROME");
  return found;
}

export type Opened = { browser: Browser; page: Page; console: string[]; close: () => Promise<void> };

/** Open `url` in a fresh headless Chrome. `audio` is a WAV the fake microphone plays. */
export async function open(url: string, opts: { width?: number; height?: number; audio?: string; headed?: boolean } = {}): Promise<Opened> {
  const browser = await chromium.launch({
    executablePath: findChrome(),
    headless: opts.headed !== true,
    args: [
      "--enable-unsafe-webgpu",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      ...(opts.audio === undefined ? [] : [`--use-file-for-fake-audio-capture=${opts.audio}`]),
    ],
  });
  const context = await browser.newContext({ viewport: { width: opts.width ?? 1440, height: opts.height ?? 900 }, permissions: ["microphone"] });
  const page = await context.newPage();
  const lines: string[] = [];
  page.on("console", (m: ConsoleMessage) => lines.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => lines.push(`[pageerror] ${e.message}`));
  await page.goto(url);
  return { browser, page, console: lines, close: () => browser.close() };
}

/** Wait until the app has its work and the sketch figure (if shown) has mounted. */
export async function settled(page: Page, timeout = 15000): Promise<void> {
  await page.waitForFunction(
    () => {
      // A plain page (a studio's front page) has no app: loaded is settled.
      if (document.getElementById("app") === null) return document.readyState === "complete";
      const app = (window as unknown as { codapple?: { model: () => { work: unknown; layersShown: { render: boolean } } } }).codapple;
      if (app === undefined || app.model().work === null) return false;
      if (!app.model().layersShown.render) return true;
      return document.querySelector(".sketch-host canvas") !== null || document.querySelector(".sketch-error") !== null;
    },
    undefined,
    { timeout },
  );
  // Two frames, so the last render is on screen.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
