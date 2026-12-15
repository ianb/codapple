// Ticks as a person reads time. A figure that loops has no last tick, so the
// Time section shows a clock, which is a familiar thing to see run on, not a
// count of ticks.

/** dapple's fixed tick rate. */
export const TICKS_PER_SECOND = 60;

/** Whole seconds of `ticks` as m:ss, or h:mm:ss from an hour on. */
export function clockReading(ticks: number): string {
  const seconds = Math.floor(Math.max(0, ticks) / TICKS_PER_SECOND);
  const two = (n: number): string => String(n).padStart(2, "0");
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** What the Time section shows: the time now, and the furthest time reached when the figure is behind it. */
export function timeReading(at: { tick: number; furthest: number }): string {
  return at.tick < at.furthest ? `${clockReading(at.tick)} / ${clockReading(at.furthest)}` : clockReading(at.tick);
}
