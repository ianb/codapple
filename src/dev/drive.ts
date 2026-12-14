// Acting as the person in a real page: scripted steps for `codapple dev shot
// --script` and the end-to-end tests. Pointer steps use the real mouse at the
// screen point of a work coordinate, so they go through the same handlers a
// person's hand does; `dispatch` steps send a Msg straight to the app.
import type { Page } from "playwright-core";
import type { Vec2 } from "../shared/journal.js";

export type Step =
  | { dispatch: unknown }
  /** A drag through the points; with `ms`, spread over that long (a stroke painted while talking). */
  | { drag: Vec2[]; ms?: number }
  | { click: Vec2 }
  /** Move the mouse to a work point without pressing (hover a mark). */
  | { hover: Vec2 }
  | { clickOn: string }
  | { select: string; value: string }
  | { type: string }
  | { key: string }
  | { wait: number }
  | { waitFor: string }
  | { shot: string };

type Stage = { left: number; top: number; view: { x: number; y: number; scale: number } };

async function stage(page: Page): Promise<Stage> {
  return page.evaluate(() => {
    const r = document.querySelector(".stage")!.getBoundingClientRect();
    const m = (window as unknown as { codapple: { model: () => { view: { x: number; y: number; scale: number } } } }).codapple.model();
    return { left: r.left, top: r.top, view: m.view };
  });
}

export async function screenPoint(page: Page, p: Vec2): Promise<Vec2> {
  const s = await stage(page);
  return [s.left + s.view.x + p[0] * s.view.scale, s.top + s.view.y + p[1] * s.view.scale];
}

/** Run steps; `shot` steps save screenshots through `onShot`. */
export async function drive(page: Page, steps: readonly Step[], onShot: (name: string) => Promise<void> = async () => {}): Promise<void> {
  for (const step of steps) {
    if ("dispatch" in step) {
      await page.evaluate((msg) => (window as unknown as { codapple: { dispatch: (m: unknown) => void } }).codapple.dispatch(msg), step.dispatch);
    } else if ("drag" in step) {
      const pts = await Promise.all(step.drag.map((p) => screenPoint(page, p)));
      await page.mouse.move(pts[0]![0], pts[0]![1]);
      await page.mouse.down();
      const pause = step.ms === undefined ? 0 : step.ms / Math.max(1, pts.length - 1);
      for (const p of pts.slice(1)) {
        await page.mouse.move(p[0], p[1], { steps: 4 });
        if (pause > 0) await page.waitForTimeout(pause);
      }
      await page.mouse.up();
    } else if ("hover" in step) {
      const [x, y] = await screenPoint(page, step.hover);
      await page.mouse.move(x, y, { steps: 3 });
    } else if ("click" in step) {
      const [x, y] = await screenPoint(page, step.click);
      await page.mouse.click(x, y);
    } else if ("clickOn" in step) {
      await page.click(step.clickOn);
    } else if ("select" in step) {
      await page.selectOption(step.select, { value: step.value });
    } else if ("type" in step) {
      await page.keyboard.type(step.type);
    } else if ("key" in step) {
      await page.keyboard.press(step.key);
    } else if ("wait" in step) {
      await page.waitForTimeout(step.wait);
    } else if ("waitFor" in step) {
      if (/^[.#[a-z]/i.test(step.waitFor) && !step.waitFor.includes("(")) await page.waitForSelector(step.waitFor, { timeout: 20000 });
      else await page.waitForFunction(step.waitFor, undefined, { timeout: 20000 });
    } else if ("shot" in step) {
      await onShot(step.shot);
    }
  }
}
