// By the drawing: its presets and, for a figure with time, the time bar. A
// preset is a named state of the figure (a dapple manifest moment): choosing
// one starts the figure live at it; Save preset keeps the state now. The time
// bar shows the tick, plays and pauses, restarts, and scrubs: back through
// what was recorded, and forward past it by playing time on with no inputs.
// Every part has a fixed slot, so nothing moves as the tick or a label changes.
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Manifest } from "@ianb/dapple/headless";
import type { SeenView } from "../../shared/journal.js";
import { at } from "../base.js";
import type { Msg } from "./model.js";
import { getLive, presetNow, presetOf, useLive } from "./live.js";
import type { Live } from "./live.js";

/** How far the scrubber reaches: a quarter past the furthest tick (at least a second past it), and never less than five seconds. */
export function scrubMax(furthest: number): number {
  return Math.max(300, furthest + 60, Math.ceil(furthest * 1.25));
}

/** Play or pause, from what the figure is now (what the bar shows can be a frame behind). */
function toggle(): void {
  const live = getLive();
  if (live !== null && live.timed) live.handle.setPaused(!live.handle.paused);
}

/** A figure with time has the bar from the start (dimmed until the figure runs), so nothing moves when it does. */
function TimeBar(): JSX.Element {
  const read = (l: Live | null): { tick: number; furthest: number; paused: boolean } | null => (l === null || !l.timed || l.handle.seed === undefined ? null : { tick: l.handle.tick, furthest: l.handle.furthestTick, paused: l.handle.paused });
  const live = useLive(read, (a, b) => a?.tick === b?.tick && a?.furthest === b?.furthest && a?.paused === b?.paused);
  // While the thumb is held the track keeps its length, or the thumb would slide from under the pointer as the furthest tick grows.
  const [held, setHeld] = useState<number | null>(null);
  const want = useRef<number | null>(null);
  const cancel = (): void => {
    if (want.current !== null) cancelAnimationFrame(want.current);
    want.current = null;
  };
  useEffect(() => {
    // Space plays and pauses from anywhere but a place that takes a space itself: text, a menu, a checkbox, and a
    // button the keyboard is on (one last clicked with the mouse keeps the focus unseen: there the space is for time).
    const key = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement;
      const now = getLive();
      if (e.key !== " " || e.repeat || e.isComposing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || now === null || !now.timed) return;
      if (t.isContentEditable || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.tagName === "A" || (t.tagName === "INPUT" && (t as HTMLInputElement).type !== "range")) return;
      if (t.tagName === "BUTTON" && t.matches(":focus-visible")) return;
      if (t.tagName === "BUTTON") t.blur();
      e.preventDefault();
      toggle();
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      cancel();
    };
  }, []);
  const s = live ?? { tick: 0, furthest: 0, paused: true };
  const seek = (tick: number): void => {
    const from = getLive();
    if (from === null) return;
    // Dragging pauses; the drawing follows the drag, one seek a frame, of the figure the drag was on.
    from.handle.setPaused(true);
    cancel();
    want.current = requestAnimationFrame(() => {
      want.current = null;
      if (getLive() === from) from.handle.seek(tick);
    });
  };
  const max = held ?? scrubMax(s.furthest);
  return (
    <fieldset class="time-bar" data-time disabled={live === null}>
      <button class="play" title={s.paused ? "Play (space)" : "Pause (space)"} data-paused={s.paused} onClick={toggle}>
        {s.paused ? "▶ Play" : "❙❙ Pause"}
      </button>
      <button class="restart" title="Start again from the first tick; what was recorded is cleared" onClick={() => {
        cancel();
        getLive()?.handle.restart();
      }}>
        ↺
      </button>
      <input
        class="scrub"
        type="range"
        aria-label="Time"
        title={`Drag to move through time: back through what happened, or past tick ${s.furthest} to play it on with no inputs`}
        min={0}
        max={max}
        step={1}
        value={Math.min(s.tick, max)}
        onPointerDown={() => setHeld(scrubMax(s.furthest))}
        onPointerUp={() => setHeld(null)}
        onPointerCancel={() => setHeld(null)}
        onBlur={() => setHeld(null)}
        onInput={(e) => seek(Number(e.currentTarget.value))}
      />
      <span class="ticks" title={`tick ${s.tick}; the furthest reached is ${s.furthest}`}>
        tick <b>{s.tick}</b> / {s.furthest}
      </span>
    </fieldset>
  );
}

function Presets({ manifest, version, seen, d, busy }: { manifest: Manifest; version: string; seen: SeenView | null; d: (msg: Msg) => void; busy: boolean }): JSX.Element {
  const names = Object.keys(manifest.moments ?? {});
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [notice, setNotice] = useState("");
  // The preset the figure is exactly at; anything done to the figure since leaves it.
  const exact = useLive(presetOf, Object.is);
  const post = async (path: string, body: unknown): Promise<{ version: string }> => {
    const response = await fetch(at(path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const answer = (await response.json()) as { error?: string; version?: string };
    if (!response.ok) throw new Error(answer.error ?? "failed");
    return { version: answer.version ?? "" };
  };
  const save = async (): Promise<void> => {
    const wanted = name.trim();
    const notified = (param: string): boolean => (manifest.accepts?.params?.[param] as { notify?: boolean } | undefined)?.notify === true;
    const preset = wanted === "" || busy || saving ? null : presetNow(wanted, { seen, notified });
    if (preset === null) return;
    setSaving(true);
    try {
      const { exact: same, dropped, ...body } = preset;
      const saved = await post("/api/preset", body);
      setName("");
      setNotice(`Saved “${wanted}”${same ? "" : ", one tick on (a preset ends on a whole tick, after anything done while paused)"}${dropped > 0 ? `, without ${dropped} pointer inputs (they depend on the window)` : ""}`);
      // The saved preset makes a new build of the figure: that build starts at it, so the state on show is kept.
      d({ type: "start", start: { preset: wanted }, version: saved.version });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (): Promise<void> => {
    setConfirm(false);
    if (exact === null) return;
    try {
      await post("/api/preset/delete", { version, name: exact });
      setNotice(`Deleted “${exact}”`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <>
      <div class="presets" data-presets>
        <select
          aria-label="Preset"
          title="Start the figure at a saved state"
          value={exact ?? ""}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setNotice("");
            d({ type: "start", start: v === "@start" ? null : { preset: v } });
            // Shown again as what the figure is at once it has started there.
            e.currentTarget.value = exact ?? "";
          }}
        >
          <option value="" disabled hidden>
            Presets
          </option>
          <option value="@start">From the start</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
              {n === manifest.preview ? " (preview)" : ""}
            </option>
          ))}
        </select>
        <button class="preset-delete" title={exact === null ? "Choose a preset to delete it" : `Delete the preset “${exact}”`} disabled={exact === null || busy} onClick={() => (confirm ? void remove() : setConfirm(true))} onBlur={() => setConfirm(false)}>
          {confirm ? "Delete?" : "Delete"}
        </button>
        <input
          class="preset-name"
          aria-label="Preset name"
          placeholder="name this state"
          maxLength={60}
          value={name}
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            e.stopPropagation();
          }}
        />
        <button class="preset-save" title="Save the figure's state now (its seed, time, inputs and parameters) as a preset" disabled={busy || saving || name.trim() === ""} onClick={() => void save()}>
          Save preset
        </button>
      </div>
      <div class="notice" role="status" title={notice} onClick={() => setNotice("")}>
        {notice}
      </div>
    </>
  );
}

/** The controls by the drawing. `info`: what the figure takes and its state, one line. */
export function FigureControls({ manifest, version, seen, d, busy, info }: { manifest: Manifest; version: string; seen: SeenView | null; d: (msg: Msg) => void; busy: boolean; info: { cues: string; status: string; summary: string } }): JSX.Element {
  return (
    <div class="figure-controls">
      <Presets manifest={manifest} version={version} seen={seen} d={d} busy={busy} />
      {(manifest.accepts?.time ?? "none") !== "none" && <TimeBar />}
      <div class="info">
        <span title="Use the hand tool to interact">{info.cues}</span>
        <span role="status">{info.status}</span>
        <output title={info.summary}>{info.summary}</output>
      </div>
    </div>
  );
}
