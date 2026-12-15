// State links: [words](state:key=value&…) in an agent's reply. Parsing, typing against the figure's
// declaration, what each problem says, and the link's passage through the message markup and titles.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FigureAt } from "../src/shared/journal.js";
import { plainText } from "../src/shared/journal.js";
import { formatMessage, parseMarkup } from "../src/shared/markup.js";
import { resolveState, stateLinkProblems, stateLinks, withoutStateLinks } from "../src/shared/state-link.js";
import type { StateContext } from "../src/shared/state-link.js";

const recorded: FigureAt = { seed: 7, tick: 90, paused: true, params: { winds: true, speed: 2 }, replay: { at: 89, exact: true, params: { speed: 2 }, inputs: "assets/inputs/abc.json" } };
const timed: StateContext = {
  accepts: {
    time: "always",
    params: {
      winds: { type: "boolean" },
      speed: { type: "number", min: 0, max: 5 },
      look: { type: "select", options: ["day", "night"] },
      note: { type: "text", maxLength: 12 },
      tick: { type: "number", min: 0, max: 9 },
      gust: { type: "button" },
      view: { type: "text" },
    },
  },
  moments: { Dusk: { inputs: "dusk.json", at: 59, seed: 3, params: { look: "night" } }, start: { at: 0 } },
  message: (id) => (id === "m-1" ? recorded : undefined),
};
const still: StateContext = { accepts: { params: { winds: { type: "boolean" } } }, moments: {}, message: () => undefined };
const clocked: StateContext = { accepts: { clock: "minute", motion: true, params: {} }, moments: { Noon: { clock: { date: "2026-06-01" }, reducedMotion: true } }, message: () => undefined };
const ok = (spec: string, ctx = timed) => {
  const r = resolveState(spec, ctx);
  assert.deepEqual(r.problems, [], spec);
  return r.state!;
};
const bad = (spec: string, ctx = timed): string => resolveState(spec, ctx).problems.join(" | ");

test("a link's query resolves to the recipe that reaches the state", () => {
  // Params alone on a figure with time: afresh with them, playing.
  assert.deepEqual(ok("winds=true&speed=2.5"), { fresh: true, seed: 42, params: { winds: true, speed: 2.5 } });
  // A tick: the run of that many ticks, waited at.
  assert.deepEqual(ok("winds=true&tick=240"), { fresh: false, seed: 42, params: { winds: true }, at: 239 });
  // A preset alone is that preset; with more, it is where the state starts from.
  assert.deepEqual(ok("preset=Dusk"), { fresh: false, seed: 3, params: { look: "night" }, at: 59, inputs: { preset: "Dusk" }, preset: "Dusk" });
  assert.deepEqual(ok("preset=Dusk&speed=3&tick=120&seed=-9"), { fresh: false, seed: -9, params: { look: "night", speed: 3 }, at: 119, inputs: { preset: "Dusk" } });
  assert.deepEqual(ok("preset=start"), { fresh: false, seed: 42, params: {}, at: 0, preset: "start" });
  // A message: the state it recorded, replayed.
  assert.deepEqual(ok("message=m-1"), { fresh: false, seed: 7, params: { speed: 2 }, at: 89, inputs: { path: "assets/inputs/abc.json" } });
  // Text takes + and percent escapes; a param named like a key is reached with param.
  assert.deepEqual(ok("note=by+the%20sea&param.tick=4&look=day").params, { note: "by the sea", tick: 4, look: "day" });
  assert.equal(ok("view=300,200,2&winds=false").view, "300 200 2");
  // An inputs file the agent wrote, replayed to a tick (or to its end), with starting params, and played on if asked.
  assert.deepEqual(ok("inputs=tour.json&speed=2&tick=50&play=true"), { fresh: false, seed: 42, params: { speed: 2 }, at: 49, inputs: { file: "tour.json" }, play: true });
  assert.deepEqual(ok("inputs=tour.json"), { fresh: false, seed: 42, params: {}, inputs: { file: "tour.json" } });
  assert.deepEqual(ok("inputs=steps.json&at=2", still), { fresh: false, seed: 42, params: {}, at: 2, inputs: { file: "steps.json" } });
  // The clock and the motion setting, as a moment has them; a preset's own are kept unless the link gives others.
  assert.deepEqual(ok("clock=2026-12-14T09:30:00Z&zone=Europe/Paris&motion=reduced", clocked), { fresh: false, seed: 42, params: {}, clock: { instant: "2026-12-14T09:30:00Z", zone: "Europe/Paris" }, reducedMotion: true });
  assert.deepEqual(ok("preset=Noon", clocked), { fresh: false, seed: 42, params: {}, clock: { date: "2026-06-01" }, reducedMotion: true, preset: "Noon" });
  assert.deepEqual(ok("preset=Noon&clock=2026-12-25&motion=full", clocked), { fresh: false, seed: 42, params: {}, clock: { date: "2026-12-25" }, reducedMotion: false });
  // Without time: the params are the state.
  assert.deepEqual(ok("winds=true", still), { fresh: false, seed: 42, params: { winds: true } });
});

test("each problem names what is wrong and what would be right", () => {
  assert.match(bad("wind=true"), /no param "wind" to set \(its params: winds, speed, look, note, tick; the other keys: preset, message, inputs, tick, at, play, seed, clock, zone, motion, view\)/);
  assert.match(bad("winds=yes"), /winds is true or false, not "yes"/);
  assert.match(bad("speed=9"), /speed is 0 to 5, not 9/);
  assert.match(bad("speed=fast"), /speed takes a number/);
  assert.match(bad("look=dusk"), /look is one of day, night, not "dusk"/);
  assert.match(bad("note=far+too+long+a+note"), /at most 12 characters/);
  assert.match(bad("gust=1"), /no param "gust" to set/);
  assert.match(bad("param.view=1+2+3"), /no param "view" to set/);
  assert.match(bad("preset=Dawn"), /no preset "Dawn" \(the presets: Dusk, start\)/);
  assert.match(bad("message=m-9"), /no message m-9 with a recorded figure state/);
  assert.match(bad("preset=Dusk&message=m-1"), /give one/);
  assert.match(bad("inputs=tour.json&preset=Dusk"), /give one/);
  assert.match(bad("inputs=../tour.json"), /inputs names an inputs file beside figure.ts/);
  assert.match(bad("inputs=dapple.json"), /inputs names an inputs file beside figure.ts/);
  assert.match(bad("at=2"), /at counts inputs, for a figure without time/);
  assert.match(bad("play=true", still), /no time, so nothing to play/);
  assert.match(bad("play=yes"), /play is true/);
  assert.match(bad("clock=2026-12-14"), /does not read the clock/);
  assert.match(bad("motion=reduced"), /does not read the motion setting/);
  assert.match(bad("clock=noon", clocked), /clock is a date \(2026-12-14\) or an instant/);
  assert.match(bad("clock=2026-12-14&zone=Europe/Paris", clocked), /zone goes with clock=<instant>/);
  assert.match(bad("motion=slow", clocked), /motion is reduced or full/);
  assert.match(bad("tick=0"), /tick is a whole number from 1/);
  assert.match(bad("tick=4", still), /no time, so no tick/);
  assert.match(bad("seed=1.5"), /seed is a whole number/);
  assert.match(bad("view=1,2"), /view is x,y,scale/);
  assert.match(bad(""), /names nothing/);
  assert.match(bad("note=%E0%A4%A"), /not key=value pairs/);
  assert.match(bad("winds=true&wind=1&speed=99"), /no param "wind".*\| speed is 0 to 5/);
  assert.deepEqual(stateLinkProblems("see [this](state:winds=maybe) and [that](state:winds=true)", timed), ['[this](state:winds=maybe): winds is true or false, not "maybe"']);
  assert.match(stateLinkProblems("[x](state:a=1)", null)[0]!, /not a dapple figure/);
});

test("a link stays in the message as written, through the markup both ways, and a title shows its words", () => {
  const text = "See it [with the winds on](state:winds=true&tick=240) by {point 300,200}, or [at dusk](state:preset=Dusk).";
  assert.deepEqual(stateLinks(text).map((l) => [l.words, l.spec]), [["with the winds on", "winds=true&tick=240"], ["at dusk", "preset=Dusk"]]);
  let n = 0;
  const parsed = parseMarkup(text, () => `k${++n}`);
  assert.equal(parsed.marks.length, 1);
  assert.equal(formatMessage(parsed), text);
  assert.equal(plainText(parsed), "See it with the winds on by [point], or at dusk.");
  assert.equal(withoutStateLinks("[a](state:x=1) and [b](https://example.com)"), "a and [b](https://example.com)");
  // A link written as code is not a link: not offered, not checked.
  const code = "Write `[words](state:wind=1)`, or\n```\n[more](state:nope=1)\n```\nand then [this](state:winds=true).";
  assert.deepEqual(stateLinks(code).map((l) => l.spec), ["winds=true"]);
  assert.deepEqual(stateLinkProblems(code, timed), []);
});
