// The live figure on show, for the parts of the page outside the figure host:
// the time bar and the sidebar's parameters drive it through dapple's mount
// handle, and a message or a mark asks what state it is in. The figure is
// state outside the model (as the clock is): what the model needs of it comes
// in on messages (a mark's tick) or is added as a message is posted.
import type { MountHandle } from "@ianb/dapple/browser";
import { useEffect, useState } from "preact/hooks";
import type { InputLine, ParamValues, SeenView } from "../../shared/journal.js";
import { portableInputs, viewParam } from "../../shared/journal.js";
import type { PostFigure, SavePreset } from "../../shared/protocol.js";

export type Live = {
  handle: MountHandle;
  /** The figure build on show. */
  version: string;
  /** It has time: a tick, play and pause. */
  timed: boolean;
  /** It draws the editor's view (a text param \`view\`): its pointer inputs are in window pixels. */
  drawsView: boolean;
  /** The preset it was started at, while its state is still exactly that; else null. */
  preset: string | null;
  /** The tick it started at: once time has moved from there it is no longer at its preset. */
  startedAt: number;
  /** That preset's revision (FigureState.presets) when the figure was started at it; null until the page has it (a preset just saved). */
  presetKey: string | null;
};

let current: Live | null = null;

export function setLive(live: Live | null): void {
  current = live;
}

export function getLive(): Live | null {
  return current;
}

/** Param values without the host-owned \`view\` (a text param: one of another type called view is the figure's own). */
export function ownParams(values: Readonly<Record<string, unknown>>): ParamValues {
  const out: ParamValues = {};
  for (const [name, v] of Object.entries(values)) if (!(name === "view" && typeof v === "string") && (typeof v === "number" || typeof v === "boolean" || typeof v === "string")) out[name] = v;
  return out;
}

/** The presets as they are now, each by its revision: set by the figure host as the manifest changes under a running figure. */
let presetKeys: Readonly<Record<string, string>> = {};

export function setPresetKeys(keys: Readonly<Record<string, string>>): void {
  presetKeys = keys;
}

/**
 * The preset the figure is exactly at: the one it started at, while time has not moved, nothing was done to it,
 * and the preset itself is still what it was (an agent can edit or delete it under a running figure).
 */
export function presetOf(live: Live | null): string | null {
  if (live === null || live.preset === null || live.handle.tick !== live.startedAt) return null;
  const now = presetKeys[live.preset];
  // A preset saved from this figure a moment ago: its revision is the first one the page hears of.
  if (live.presetKey === null && now !== undefined) live.presetKey = now;
  return live.presetKey === null || live.presetKey === now ? live.preset : null;
}

/** The figure on show was just saved as a preset, at the tick it was at then: it is at that preset, without starting again. */
export function savedAs(live: Live, a: { name: string; tick: number }): void {
  if (current !== live) return;
  live.preset = a.name;
  live.startedAt = a.tick;
  live.presetKey = null;
}

/** Lines of an inputs file that are inputs (not the date, clock start or motion setting it opens with). */
const isInput = (e: InputLine): boolean => e.type !== "clock-start" && e.type !== "motion";

/** The state of the figure on show, to send with a message; null when there is none (an SVG drawing, history, not yet running). */
export function figureNow(): PostFigure | null {
  const live = current;
  const rec = live?.handle.recording();
  if (live == null || rec === undefined) return null;
  const { inputs, dropped } = portableInputs(rec.inputs as InputLine[], live.drawsView);
  return {
    seed: rec.seed,
    ...(live.timed ? { tick: rec.tick, paused: live.handle.paused } : {}),
    params: ownParams(live.handle.params),
    ...(presetOf(live) === null ? {} : { preset: live.preset as string }),
    replay: { at: live.timed ? rec.at : inputs.filter(isInput).length, exact: rec.exact, params: ownParams(rec.params), inputs, ...(dropped > 0 ? { dropped } : {}) },
  };
}

/** For a mark being made: the tick and params now, when the figure has time and is playing (paused, the message's state covers every mark). */
export function playingNow(): { tick: number; params: ParamValues } | null {
  const live = current;
  if (live === null || !live.timed || live.handle.paused || live.handle.seed === undefined) return null;
  return { tick: live.handle.tick, params: ownParams(live.handle.params) };
}

/**
 * The figure's state as a preset to save. A figure without time whose every recorded input set a param it is not
 * notified of is saved as its param values alone (no inputs file): the values are the whole state. A figure that
 * draws the view saves the view as its \`view\` param, without its window-bound pointer inputs.
 */
export function presetNow(name: string, a: { seen: SeenView | null; notified: (param: string) => boolean }): (SavePreset & { exact: boolean; dropped: number }) | null {
  const live = current;
  const rec = live?.handle.recording();
  if (live == null || rec === undefined) return null;
  const { inputs, dropped } = portableInputs(rec.inputs as InputLine[], live.drawsView);
  const view = live.drawsView && a.seen !== null ? { view: viewParam(a.seen) } : {};
  const made = inputs.filter(isInput);
  if (!live.timed && made.every((e) => e.type === "param" && e.name !== undefined && !a.notified(e.name))) {
    return { version: live.version, name, seed: rec.seed, params: { ...ownParams(live.handle.params), ...view }, inputs: inputs.filter((e) => !isInput(e)), exact: true, dropped };
  }
  return { version: live.version, name, seed: rec.seed, ...(live.timed ? { at: rec.at } : {}), params: { ...ownParams(rec.params), ...view }, inputs, exact: rec.exact, dropped };
}

/** What the figure host knows of the drawing on show that the sidebar says: its wake state, its summary, and whether it is mid-change. */
export type FigureInfo = { status: string; summary: string; busy: boolean };

let info: FigureInfo = { status: "", summary: "", busy: false };

export function setFigureInfo(next: FigureInfo): void {
  if (next.status !== info.status || next.summary !== info.summary || next.busy !== info.busy) info = next;
}

/** Read something outside the model every animation frame; the component redraws when `same` says it changed. */
function usePolled<T>(read: () => T, same: (a: T, b: T) => boolean): T {
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    let last = value;
    let frame = requestAnimationFrame(function poll() {
      const next = read();
      if (!same(last, next)) {
        last = next;
        setValue(next);
      }
      frame = requestAnimationFrame(poll);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return value;
}

/** Read something of the live figure every animation frame; the component redraws when `same` says it changed. */
export function useLive<T>(read: (live: Live | null) => T, same: (a: T, b: T) => boolean): T {
  return usePolled(() => read(current), same);
}

/** The figure host's word on the drawing on show (replaced when it changes, so identity says so). */
export function useFigureInfo(): FigureInfo {
  return usePolled(() => info, Object.is);
}
