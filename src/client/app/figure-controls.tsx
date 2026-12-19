// In the sidebar, with the tools: the figure's time, its presets and what it
// says of itself. Nothing is laid over the drawing. A preset is a named state
// of the figure (a dapple manifest moment): choosing one starts the figure live
// at it; Save preset keeps the state now. Time plays and pauses, restarts, and
// scrubs: back through what was recorded, and forward past it by playing time
// on with no inputs. The sidebar is narrow, so each section is stacked rows of
// fixed height: nothing moves as the time, a label or a notice changes, and a
// long name is cut short with its whole text in a title.
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Manifest } from "@ianb/dapple/headless";
import type { SeenView } from "../../shared/journal.js";
import { atFront, clockReading, timeReading, timelineTicks } from "../../shared/clock.js";
import { at } from "../base.js";
import type { Msg } from "./model.js";
import { getLive, presetNow, presetOf, savedAs, useFigureInfo, useLive } from "./live.js";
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

/** A figure with time has the section from the start (dimmed until the figure runs), so nothing moves when it does. */
function TimeBar({ status, track, span }: { span: number; status: string; track: NonNullable<Manifest["presentation"]>["soundtrack"] }): JSX.Element {
  const music = useLive((l) => {
    const audio = l?.handle.soundtrack;
    return audio && { audio, duration: audio.durationTicks, muted: audio.muted, volume: audio.volume, error: audio.error };
  }, (a, b) => a?.audio === b?.audio && a?.duration === b?.duration && a?.volume === b?.volume && a?.muted === b?.muted && a?.error === b?.error);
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
    // Keep playing through a song scrub. Ordinary simulations wait at the chosen tick.
    if (!from.handle.soundtrack) from.handle.setPaused(true);
    cancel();
    want.current = requestAnimationFrame(() => {
      want.current = null;
      if (getLive() === from) from.handle.seek(tick);
    });
  };
  // Keep the full authored span available from the first frame. Longer recordings stay reachable.
  const max = held ?? (music?.duration || Math.max(span, atFront(s) ? s.furthest : scrubMax(s.furthest)));
  return (
    <fieldset class="group time-bar" data-time disabled={live === null}>
      <div class="group-title">{track ? "Soundtrack" : "Time"}</div>
      {track && <div class="track-title">{[track.title, track.artist].filter(Boolean).join(" · ")}</div>}
      <div class="row">
      <button class="play" title={s.paused ? "Play (space)" : "Pause (space)"} data-paused={s.paused} onClick={toggle}>
        {s.paused ? "▶ Play" : "❙❙ Pause"}
      </button>
      <button class="next-frame" title="Pause and advance one frame" aria-label="Next frame" onClick={() => {
        const from = getLive();
        if (!from?.timed) return;
        cancel();
        from.handle.setPaused(true);
        from.handle.seek(from.handle.tick + 1);
      }}>
        ▶︎│
      </button>
      <button class="restart" title="Start again from the first tick; what was recorded is cleared" onClick={() => {
        cancel();
        getLive()?.handle.restart();
      }}>
        ↺
      </button>
      </div>
      <input
        class="scrub"
        type="range"
        aria-label="Time"
        title={track ? "Seek in the song and animation" : `Drag to move through time: back through what happened, or past tick ${s.furthest} to play it on with no inputs`}
        min={0}
        max={max}
        step={1}
        value={Math.min(s.tick, max)}
        onPointerDown={() => setHeld(max)}
        onPointerUp={() => setHeld(null)}
        onPointerCancel={() => setHeld(null)}
        onBlur={() => setHeld(null)}
        onInput={(e) => seek(Number(e.currentTarget.value))}
      />
      {/* Empty while the figure plays at the front; the slot keeps its height. The ticks are in the title and the data. */}
      <span class="clock" data-tick={s.tick} data-furthest={s.furthest} title={`tick ${s.tick}; the furthest reached is ${s.furthest}`}>
        {music ? clockReading(s.tick) + " / " + (music.duration ? clockReading(music.duration) : "…") : timeReading(s)}
      </span>
      {music && <div class="row track-volume">
        <button type="button" aria-pressed={music.muted} onClick={() => { music.audio.muted = !music.muted; }}>{music.muted ? "Unmute" : "Mute"}</button>
        <input type="range" aria-label="Soundtrack volume" min={0} max={100} value={Math.round(music.volume * 100)}
          onInput={e => { music.audio.volume = e.currentTarget.valueAsNumber / 100; music.audio.muted = false; }} />
      </div>}
      {track?.credit && <details class="track-credit"><summary>Track credits</summary>{track.credit}</details>}
      {/* Asleep until a tick, or at rest: its own line, there whether or not it says anything. */}
      <span class="line status" role="status" title={music?.error || status}>
        {music?.error || status}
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
    const from = getLive();
    const preset = wanted === "" || busy || saving || from === null ? null : presetNow(wanted, { seen, notified });
    if (preset === null || from === null) return;
    const tick = from.handle.tick;
    setSaving(true);
    try {
      const { exact: same, dropped, ...body } = preset;
      await post("/api/preset", body);
      setName("");
      setNotice(`Saved “${wanted}”${same ? "" : ", one tick on (a preset ends on a whole tick, after anything done while paused)"}${dropped > 0 ? `, without ${dropped} pointer inputs (they depend on the window)` : ""}`);
      // The figure goes on as it is: a preset is no new build. Saved exactly as it stands, it is at that preset.
      if (same && dropped === 0) savedAs(from, { name: wanted, tick });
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
    <div class="group presets" data-presets>
      <div class="group-title">Presets</div>
        <select
          aria-label="Preset"
          title={exact === null ? "Start the figure at a saved state" : `At the preset “${exact}”. Choose another to start the figure there.`}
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
      <div class="row">
        <button class="preset-save" title="Save the figure's state now (its seed, time, inputs and parameters) as a preset" disabled={busy || saving || name.trim() === ""} onClick={() => void save()}>
          Save
        </button>
        <button class="preset-delete" title={exact === null ? "Choose a preset to delete it" : `Delete the preset “${exact}”`} disabled={exact === null || busy} onClick={() => (confirm ? void remove() : setConfirm(true))} onBlur={() => setConfirm(false)}>
          {confirm ? "Delete?" : "Delete"}
        </button>
      </div>
      {/* What a save or a delete came to: its own line, there whether or not it says anything (click to clear). */}
      <div class="line notice" role="status" title={notice} onClick={() => setNotice("")}>
        {notice}
      </div>
    </div>
  );
}

/** What the figure takes from the person, in a few words: "down · keys: r · wheel". */
function cuesOf(manifest: Manifest): string {
  const accepts = manifest.accepts;
  return [accepts?.pointer?.join(", "), accepts?.keys && `keys: ${accepts.keys === "all" ? "all" : accepts.keys.join(", ")}`, accepts?.wheel && "wheel", accepts?.pinch && "pinch"].filter(Boolean).join(" · ");
}

/**
 * The figure's sections of the sidebar: Time (a figure with time), Presets (every dapple figure, so its state can
 * always be saved), and Figure: what it takes from the person, and its summary when it gives one.
 */
export function FigureControls({ manifest, version, seen, d }: { manifest: Manifest; version: string; seen: SeenView | null; d: (msg: Msg) => void }): JSX.Element {
  const info = useFigureInfo();
  const cues = cuesOf(manifest);
  const host = manifest.hosts?.codapple as { durationSeconds?: unknown } | undefined;
  return (
    <div class="figure-controls">
      {(manifest.accepts?.time ?? "none") !== "none" && <TimeBar span={timelineTicks(host?.durationSeconds)} status={info.status} track={manifest.presentation?.soundtrack} />}
      <Presets manifest={manifest} version={version} seen={seen} d={d} busy={info.busy} />
      {(cues !== "" || manifest.summary === true) && (
        <div class="group figure-info" data-figure-info>
          <div class="group-title">Figure</div>
          {cues !== "" && (
            <span class="line cues" title={`The drawing takes: ${cues}. Use the hand tool (Pan & use) to reach it.`}>
              {cues}
            </span>
          )}
          {manifest.summary === true && (
            <output class="line" title={info.summary}>
              {info.summary}
            </output>
          )}
        </div>
      )}
    </div>
  );
}
