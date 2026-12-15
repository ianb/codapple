import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageEntry } from "../src/shared/journal.js";
import { MarkupError, formatMessage, parseMarkup } from "../src/shared/markup.js";

function parse(text: string) {
  let i = 0;
  return parseMarkup(text, () => `k${++i}`);
}

test("plain text is one part", () => {
  assert.deepEqual(parse("hello"), { parts: [{ text: "hello" }], marks: [] });
  assert.deepEqual(parse(""), { parts: [], marks: [] });
});

test("each mark kind", () => {
  const r = parse("a {point 1,2} b {path 0,0 5,5 9.5,1} c {area 0,0 4,0 4,4} d {arrow 1,1 8,8} e");
  assert.deepEqual(r.marks.map((m) => m.shape), [
    { kind: "point", at: [1, 2] },
    { kind: "path", points: [[0, 0], [5, 5], [9.5, 1]] },
    { kind: "area", points: [[0, 0], [4, 0], [4, 4]] },
    { kind: "arrow", from: [1, 1], to: [8, 8] },
  ]);
  assert.deepEqual(r.parts, [
    { text: "a " }, { mark: "k1" }, { text: " b " }, { mark: "k2" }, { text: " c " }, { mark: "k3" }, { text: " d " }, { mark: "k4" }, { text: " e" },
  ]);
});

test("adjacent marks and leading/trailing marks", () => {
  const r = parse("{point 1,2}{point 3,4}");
  assert.deepEqual(r.parts, [{ mark: "k1" }, { mark: "k2" }]);
});

test("image", () => {
  const r = parse("see {image assets/a b.png} ok");
  assert.deepEqual(r.parts, [{ text: "see " }, { image: "assets/a b.png" }, { text: " ok" }]);
  assert.deepEqual(r.marks, []);
});

test("negative and decimal coordinates, extra spaces", () => {
  assert.deepEqual(parse("{ point  -3.5,4 }").marks[0]!.shape, { kind: "point", at: [-3.5, 4] });
});

test("errors", () => {
  assert.throws(() => parse("{point a,b}"), (e: Error) => e instanceof MarkupError && /"a,b" is not x,y in \{point a,b\}/.test(e.message));
  assert.throws(() => parse("{point 1,2,3}"), /is not x,y/);
  assert.throws(() => parse("{point 1}"), /is not x,y/);
  assert.throws(() => parse("{point}"), /\{point\} needs at least 1 point, got 0/);
  assert.throws(() => parse("{path 1,2}"), /\{path\} needs at least 2 points, got 1/);
  assert.throws(() => parse("{area 1,2 3,4}"), /\{area\} needs at least 3 points, got 2/);
  assert.throws(() => parse("{arrow 1,2}"), /\{arrow\} needs at least 2 points, got 1/);
  assert.throws(() => parse("{star 1,2}"), /unknown mark \{star 1,2\}: use point, path, area, arrow, paint, erase, label or image/);
  assert.throws(() => parse("{}"), MarkupError);
});

test("formatMessage round trips", () => {
  const text = "a {point 1,2} b {path 0,0 5,5} c {area 0,0 4,0 4,4} d {arrow 1,1 8,8} e {image assets/x.png}";
  const { parts, marks } = parse(text);
  assert.equal(formatMessage({ parts, marks }), text);
  const again = parse(formatMessage({ parts, marks }));
  assert.deepEqual(again, { parts, marks });
});

test("formatMessage rounds to one decimal and shows unknown marks", () => {
  const m = { parts: [{ mark: "a" }, { mark: "zz" }], marks: [{ id: "a", shape: { kind: "point" as const, at: [1.234, 5.678] as [number, number] } }] };
  assert.equal(formatMessage(m), "{point 1.2,5.7}{mark ?}");
});

function longPath(kind: "path" | "area", n: number): Pick<MessageEntry, "parts" | "marks"> {
  const points = Array.from({ length: n }, (_, i): [number, number] => [i * 10, 100 - i]);
  return { parts: [{ mark: "p" }], marks: [{ id: "p", shape: { kind, points } }] };
}

test("long paths and areas shorten unless full", () => {
  const m = longPath("path", 8);
  assert.equal(formatMessage(m), "{path of 8 points, from 0,100 to 70,93, within 0,93..70,100}");
  assert.equal(formatMessage(longPath("area", 7)), "{area of 7 points, from 0,100 to 60,94, within 0,94..60,100}");
  assert.match(formatMessage(m, { full: true }), /^\{path 0,100 10,99 .* 70,93\}$/);
});

test("paths of exactly 6 points are not shortened", () => {
  assert.match(formatMessage(longPath("path", 6)), /^\{path 0,100 /);
});

test("an empty coordinate is an error, not zero", () => {
  assert.throws(() => parseMarkup("{point 1,}", () => "k"), /is not x,y/);
  assert.throws(() => parseMarkup("{point ,}", () => "k"), /is not x,y/);
});

test("paint and erase marks: layer, brush size, points", () => {
  const r = parse("wider {paint water 24px 1,2 3,4} and {erase land 10px 5,5}");
  assert.deepEqual(r.marks.map((m) => m.shape), [
    { kind: "paint", layer: "water", size: 24, points: [[1, 2], [3, 4]] },
    { kind: "paint", layer: "land", size: 10, points: [[5, 5]], erase: true },
  ]);
  assert.equal(formatMessage(r), "wider {paint water 24px 1,2 3,4} and {erase land 10px 5,5}");
  assert.throws(() => parse("{paint water 1,2}"), /<size>px/);
  const long = { parts: [{ mark: "p" }], marks: [{ id: "p", shape: { kind: "paint" as const, layer: "water", size: 24, points: Array.from({ length: 8 }, (_, i): [number, number] => [i, 0]) } }] };
  assert.equal(formatMessage(long), "{paint water 24px of 8 points, from 0,0 to 7,0, within 0,0..7,0}");
});

test("a span's end is {/n}: numbered by [n] before its mark, or by the marks' order", () => {
  const r = parse("make {point 1,1} the river [7]{path 0,0 9,9} wider down to the sea{/7}");
  assert.deepEqual(r.parts, [{ text: "make " }, { mark: "k1" }, { text: " the river " }, { mark: "k2" }, { text: " wider down to the sea" }, { end: "k2" }]);
  assert.deepEqual(parse("{point 1,1} {path 0,0 9,9} a{/2}").parts.at(-1), { end: "k2" });
  assert.throws(() => parse("a{/1}"), MarkupError);
  // Formatted: numbered by place without `numbers`, by the thread's numbers with them; it parses back the same.
  assert.equal(formatMessage(r), "make {point 1,1} the river [2]{path 0,0 9,9} wider down to the sea{/2}");
  assert.equal(formatMessage(r, { numbers: new Map([["k1", 4], ["k2", 5]]) }), "make [4]{point 1,1} the river [5]{path 0,0 9,9} wider down to the sea{/5}");
  assert.deepEqual(parse(formatMessage(r)), r);
});

test("a mark made while the figure played carries its tick through markup, both ways", () => {
  let n = 0;
  const { parts, marks } = parseMarkup("here {point 300,200 @240} and {path 1,2 3,4 @7}, call it {label 5,6 @12 Varrow Bay} not {label 5,6 Varrow}", () => `k${++n}`);
  assert.deepEqual(marks.map((k) => k.tick), [240, 7, 12, undefined]);
  assert.deepEqual(marks[0]!.shape, { kind: "point", at: [300, 200] });
  assert.deepEqual(marks[2]!.shape, { kind: "label", at: [5, 6], text: "Varrow Bay" });
  assert.equal(formatMessage({ parts, marks }), "here {point 300,200 @240} and {path 1,2 3,4 @7}, call it {label 5,6 @12 Varrow Bay} not {label 5,6 Varrow}");
  // A long path is shortened; its tick still shows.
  const long = { id: "p", tick: 9, shape: { kind: "path" as const, points: Array.from({ length: 8 }, (_, i): [number, number] => [i, i]) } };
  assert.match(formatMessage({ parts: [{ mark: "p" }], marks: [long] }), /^\{path of 8 points, .* @9\}$/);
});
