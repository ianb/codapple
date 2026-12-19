import assert from "node:assert/strict";
import { test } from "node:test";
import { clockReading, timeReading, timelineTicks } from "../src/shared/clock.js";

test("ticks read as a clock; the furthest time shows only when the figure is behind it", () => {
  assert.equal(clockReading(0), "0:00");
  assert.equal(clockReading(59), "0:00");
  assert.equal(clockReading(60 * 75 + 30), "1:15");
  assert.equal(clockReading(60 * 3725), "1:02:05");
  assert.equal(timeReading({ tick: 600, furthest: 600, paused: false }), "", "playing at the front: no number");
  assert.equal(timeReading({ tick: 600, furthest: 600, paused: true }), "0:10");
  assert.equal(timeReading({ tick: 30, furthest: 2520, paused: true }), "0:00 / 0:42");
  assert.equal(timeReading({ tick: 30, furthest: 2520, paused: false }), "0:00 / 0:42", "playing again from behind");
});

test("the time bar shows at least five seconds and covers a complete authored loop", () => {
  for (const value of [undefined, -1, 1.4, NaN, Infinity, "12"]) assert.equal(timelineTicks(value), 300);
  assert.equal(timelineTicks(12), 720);
  assert.equal(timelineTicks(5.01), 301);
});
