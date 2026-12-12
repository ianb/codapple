// Agent messages are Markdown, rendered by marked and cleaned by DOMPurify.
// A message's text comes in parts with marks between them: the whole run is
// one Markdown document, with a placeholder where each mark sits, so a mark
// stays inline in its sentence; after cleaning, each placeholder becomes the
// mark's chip (HTML this module writes, from escaped text).

import DOMPurify from "dompurify";
import { marked } from "marked";

// Links open beside the page.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noreferrer");
  }
});

/** One piece of a message's text run: words, or a chip standing for a mark. */
export type Piece = { text: string } | { chip: string };

// Private-use characters around a chip's index: Markdown leaves them alone.
const OPEN = "";
const CLOSE = "";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The run as HTML: Markdown for the words, each chip's HTML (already safe) where its mark sat. */
export function markdownHtml(pieces: readonly Piece[]): string {
  const chips: string[] = [];
  const text = pieces.map((p) => ("text" in p ? p.text.replaceAll(OPEN, "").replaceAll(CLOSE, "") : `${OPEN}${chips.push(p.chip) - 1}${CLOSE}`)).join("");
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, breaks: true }));
  return html.replace(new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g"), (_, i: string) => chips[Number(i)] ?? "");
}
