import assert from "node:assert/strict";
import { test } from "node:test";
import { clockReading, timeReading } from "../src/shared/clock.js";

test("ticks read as a clock; the furthest time shows only when the figure is behind it", () => {
  assert.equal(clockReading(0), "0:00");
  assert.equal(clockReading(59), "0:00");
  assert.equal(clockReading(60 * 75 + 30), "1:15");
  assert.equal(clockReading(60 * 3725), "1:02:05");
  assert.equal(timeReading({ tick: 600, furthest: 600 }), "0:10");
  assert.equal(timeReading({ tick: 30, furthest: 2520 }), "0:00 / 0:42");
});
