import assert from "node:assert/strict";
import { test } from "node:test";
import { parakeetWords, wordsOf } from "../src/server/transcribe.js";

test("parakeet's word pieces join into words; a piece with a leading space starts one; seconds become ms", () => {
  const tokens = [
    { text: " P", start: 0.08, end: 0.16 },
    { text: "ut", start: 0.16, end: 0.32 },
    { text: " a", start: 0.32, end: 0.4 },
    { text: " c", start: 0.4, end: 0.48 },
    { text: "astle", start: 0.48, end: 0.8 },
    { text: ",", start: 0.8, end: 0.88 },
  ];
  assert.deepEqual(parakeetWords({ sentences: [{ tokens: tokens.slice(0, 3) }, { tokens: tokens.slice(3) }] }), [
    { text: "Put", start: 80, end: 320 },
    { text: "a", start: 320, end: 400 },
    { text: "castle,", start: 400, end: 880 },
  ]);
  assert.deepEqual(parakeetWords({ sentences: [] }), []);
});

test("whisper's per-word segments: blanks dropped", () => {
  assert.deepEqual(wordsOf({ transcription: [{ text: "", offsets: { from: 0, to: 0 } }, { text: " Put", offsets: { from: 50, to: 300 } }] }), [{ text: "Put", start: 50, end: 300 }]);
});
