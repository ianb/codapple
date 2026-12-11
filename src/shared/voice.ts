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
 *
 * A mark whose gesture lasted (a stroke, a dragged path) also gets an end
 * part, placed by its `end` time the same way: "make the river {paint} wider
 * from here down to the sea {/}". When no word falls inside, the span is
 * dropped and only the mark stays. At one instant an end comes before a start,
 * so one stroke closes before the next opens.
 */
export function interleave(words: readonly Word[], marks: readonly Mark[]): Part[] {
  type Event = { at: number; order: number; part: Part };
  const events: Event[] = [];
  for (const k of marks) {
    events.push({ at: k.t ?? 0, order: 1, part: { mark: k.id } });
    if (k.end !== undefined && k.end > (k.t ?? 0)) events.push({ at: k.end, order: 0, part: { end: k.id } });
  }
  events.sort((a, b) => a.at - b.at || a.order - b.order);
  const parts: Part[] = [];
  let text = "";
  let e = 0;
  const flush = (): void => {
    if (text !== "") parts.push({ text });
    text = "";
  };
  const place = (ev: Event): void => {
    flush();
    parts.push(ev.part);
    text = " ";
  };
  for (const w of words) {
    while (e < events.length && events[e]!.at < w.start) place(events[e++]!);
    text += text === "" || text.endsWith(" ") ? w.text : ` ${w.text}`;
  }
  while (e < events.length) {
    flush();
    parts.push(events[e++]!.part);
  }
  flush();
  return dropEmptySpans(parts);
}

/** Remove an end part when no words lie between it and its mark: a quick gesture is just a mark. */
function dropEmptySpans(parts: Part[]): Part[] {
  const out = parts.filter((p, i) => {
    if (!("end" in p)) return true;
    const from = parts.findIndex((q) => "mark" in q && q.mark === p.end);
    return from !== -1 && parts.slice(from + 1, i).some((q) => "text" in q && q.text.trim() !== "");
  });
  // Merge the text pieces a removed end separated.
  const merged: Part[] = [];
  for (const p of out) {
    const prev = merged.at(-1);
    if ("text" in p && prev !== undefined && "text" in prev) {
      const joined = `${prev.text}${p.text}`.replace(/ {2,}/g, " ");
      merged[merged.length - 1] = { text: joined };
    } else merged.push(p);
  }
  return merged;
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
