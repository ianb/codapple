// Agent messages are Markdown, rendered by marked and cleaned by DOMPurify.
// A message's text comes in parts with marks between them; each part is
// rendered on its own, and a part with no block structure stays inline beside
// its marks.

import DOMPurify from "dompurify";
import { marked } from "marked";
import type { JSX } from "preact";

// Links open beside the page.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noreferrer");
  }
});

const BLOCK = /^\s*([-*+]|\d+[.)])\s|^#{1,6}\s|^>|^```|\n\s*\n/m;

export function markdown(text: string): JSX.Element {
  const block = BLOCK.test(text.trim());
  const html = DOMPurify.sanitize(block ? marked.parse(text, { async: false, breaks: true }) : marked.parseInline(text, { async: false, breaks: true }));
  return block ? <div class="md" dangerouslySetInnerHTML={{ __html: html }} /> : <span class="md-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}
