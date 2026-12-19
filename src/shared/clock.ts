// Ticks as a person reads time, for the Time section: a clock, and only when
// the figure is at a moment (paused, or behind the furthest time reached).

/** dapple's fixed tick rate. */
export const TICKS_PER_SECOND = 60;

/** An authored viewing range is a minimum, never a playback limit. */
export function timelineTicks(seconds: unknown): number {
  const ticks = typeof seconds === "number" ? Math.ceil(seconds * TICKS_PER_SECOND) : 0;
  return Math.max(5 * TICKS_PER_SECOND, Number.isSafeInteger(ticks) ? ticks : 0);
}

/** Whole seconds of `ticks` as m:ss, or h:mm:ss from an hour on. */
export function clockReading(ticks: number): string {
  const seconds = Math.floor(Math.max(0, ticks) / TICKS_PER_SECOND);
  const two = (n: number): string => String(n).padStart(2, "0");
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** A figure playing at the front of its time, like a live stream: no moment to name. */
export function atFront(at: { tick: number; furthest: number; paused: boolean }): boolean {
  return !at.paused && at.tick >= at.furthest;
}

/**
 * What the Time section shows. Nothing while the figure plays at the front: a figure that loops has no
 * last tick, and a number that only runs up says nothing. Paused or behind, the moment it is at, and the
 * furthest time reached when it is behind that.
 */
export function timeReading(at: { tick: number; furthest: number; paused: boolean }): string {
  if (atFront(at)) return "";
  return at.tick < at.furthest ? `${clockReading(at.tick)} / ${clockReading(at.furthest)}` : clockReading(at.tick);
}
