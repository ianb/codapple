import assert from "node:assert/strict";
import { test } from "node:test";
import type { Mark } from "../src/shared/journal.js";
import type { Word } from "../src/shared/protocol.js";
import { interleave, spreadWords } from "../src/shared/voice.js";

const words = (...ws: [string, number][]): Word[] => ws.map(([text, start]) => ({ text, start, end: start + 100 }));
const mark = (id: string, t?: number): Mark => ({ id, shape: { kind: "point", at: [0, 0] }, ...(t === undefined ? {} : { t }) });

const sentence = words(["put", 0], ["a", 200], ["castle", 400], ["here", 600]);

test("no marks: one text part", () => {
  assert.deepEqual(interleave(sentence, []), [{ text: "put a castle here" }]);
});

test("no words: just the marks", () => {
  assert.deepEqual(interleave([], [mark("a", 5), mark("b", 1)]), [{ mark: "b" }, { mark: "a" }]);
  assert.deepEqual(interleave([], []), []);
});

test("a mark during a word goes after the words that started before it", () => {
  // t=450 falls during "castle" (starts 400): it goes after "castle", before "here".
  assert.deepEqual(interleave(sentence, [mark("a", 450)]), [{ text: "put a castle" }, { mark: "a" }, { text: " here" }]);
});

test("a mark exactly at a word's start goes after that word", () => {
  assert.deepEqual(interleave(sentence, [mark("a", 400)]), [{ text: "put a castle" }, { mark: "a" }, { text: " here" }]);
});

test("mark before all words", () => {
  assert.deepEqual(interleave(sentence, [mark("a", -1)]), [{ mark: "a" }, { text: " put a castle here" }]);
  // A mark at t=0 is not before "put" (start 0), so it follows it.
  assert.deepEqual(interleave(sentence, [mark("a", 0)]), [{ text: "put" }, { mark: "a" }, { text: " a castle here" }]);
});

test("mark after all words", () => {
  assert.deepEqual(interleave(sentence, [mark("a", 9000)]), [{ text: "put a castle here" }, { mark: "a" }]);
});

test("several marks between two words keep time order", () => {
  const r = interleave(sentence, [mark("late", 350), mark("early", 250), mark("x", 300)]);
  assert.deepEqual(r, [{ text: "put a" }, { mark: "early" }, { text: " " }, { mark: "x" }, { text: " " }, { mark: "late" }, { text: " castle here" }]);
});

test("marks on both sides and at the end", () => {
  const r = interleave(sentence, [mark("a", 100), mark("b", 500), mark("c", 5000)]);
  assert.deepEqual(r, [{ text: "put" }, { mark: "a" }, { text: " a castle" }, { mark: "b" }, { text: " here" }, { mark: "c" }]);
});

test("spreadWords spreads evenly", () => {
  assert.deepEqual(spreadWords("a b  c d", 4000), [
    { text: "a", start: 0, end: 1000 },
    { text: "b", start: 1000, end: 2000 },
    { text: "c", start: 2000, end: 3000 },
    { text: "d", start: 3000, end: 4000 },
  ]);
  assert.deepEqual(spreadWords("   ", 1000), []);
  assert.deepEqual(spreadWords("", 0), []);
});

const spanned = (id: string, t: number, end: number): Mark => ({ id, shape: { kind: "path", points: [[0, 0], [1, 1]] }, t, end });

test("a gesture that lasted over words is a span: the mark where it began, an end where it ended", () => {
  // 250..650: begins before "castle" (400), ends after "here" started (600).
  assert.deepEqual(interleave(sentence, [spanned("a", 250, 650)]), [{ text: "put a" }, { mark: "a" }, { text: " castle here" }, { end: "a" }]);
  assert.deepEqual(interleave(sentence, [spanned("a", 100, 450)]), [{ text: "put" }, { mark: "a" }, { text: " a castle" }, { end: "a" }, { text: " here" }]);
});

test("a span with no words inside is just its mark", () => {
  assert.deepEqual(interleave(sentence, [spanned("a", 410, 590)]), [{ text: "put a castle" }, { mark: "a" }, { text: " here" }]);
  assert.deepEqual(interleave(sentence, [spanned("a", 410, 410)]), [{ text: "put a castle" }, { mark: "a" }, { text: " here" }]);
});

test("one stroke ends before the next begins at the same instant; spans can nest with points", () => {
  const r = interleave(sentence, [spanned("a", 100, 450), spanned("b", 450, 700), mark("p", 300)]);
  assert.deepEqual(r, [{ text: "put" }, { mark: "a" }, { text: " a" }, { mark: "p" }, { text: " castle" }, { end: "a" }, { text: " " }, { mark: "b" }, { text: " here" }, { end: "b" }]);
});
