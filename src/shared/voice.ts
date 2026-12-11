// Point and talk: a recording's words and the marks made while it ran become
// one message, each mark set between the words around the moment it was
// made. Pure, so it is tested without a microphone.
import type { Mark, Part } from "./journal.js";
import type { Word } from "./protocol.js";

/**
 * Interleave words and marks by time. A mark goes after every word that
 * started strictly before it (a mark at a word's very start goes before that
 * word), so "put a castle here [point]" holds when the point lands while
 * "here" is said or just after.
 */
export function interleave(words: readonly Word[], marks: readonly Mark[]): Part[] {
  const byTime = [...marks].sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  const parts: Part[] = [];
  let text = "";
  let m = 0;
  const flush = (): void => {
    if (text !== "") parts.push({ text });
    text = "";
  };
  for (const w of words) {
    while (m < byTime.length && (byTime[m]!.t ?? 0) < w.start) {
      flush();
      parts.push({ mark: byTime[m]!.id });
      text = " ";
      m++;
    }
    text += text === "" || text.endsWith(" ") ? w.text : ` ${w.text}`;
  }
  while (m < byTime.length) {
    flush();
    parts.push({ mark: byTime[m]!.id });
    m++;
  }
  flush();
  return parts;
}

/**
 * The same, for the live transcript, which has no word times: the words are
 * spread evenly over the recording's length.
 */
export function spreadWords(text: string, durationMs: number): Word[] {
  const words = text.split(/\s+/).filter((w) => w !== "");
  const step = words.length === 0 ? 0 : durationMs / words.length;
  return words.map((w, i) => ({ text: w, start: i * step, end: (i + 1) * step }));
}
