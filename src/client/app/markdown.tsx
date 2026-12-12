// A small Markdown renderer for agent messages: paragraphs, line breaks,
// headings, lists, quotes, code, bold, italic and links. It builds elements,
// never HTML strings, so nothing in a message can inject markup. A message's
// text comes in parts with marks between them; each part is rendered on its
// own, and a part that holds no block structure stays inline beside its marks.

import type { JSX } from "preact";

/** Inline Markdown: `code`, **bold**, *italic* / _italic_, [text](url). */
export function inline(text: string, key = ""): (string | JSX.Element)[] {
  const out: (string | JSX.Element)[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\b_[^_\s][^_]*_\b)|(\[[^\]]+\]\((?:https?:|\/|\.)[^)\s]*\))/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${n++}`;
    if (m[1] !== undefined) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (m[2] !== undefined) out.push(<strong key={k}>{inline(t.slice(2, -2), k)}</strong>);
    else if (m[3] !== undefined || m[4] !== undefined) out.push(<em key={k}>{inline(t.slice(1, -1), k)}</em>);
    else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      out.push(
        <a key={k} href={href!} target="_blank" rel="noreferrer">
          {inline(label!, k)}
        </a>,
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Lines joined with <br>, each with inline Markdown. */
function lines(ls: string[], key: string): (string | JSX.Element)[] {
  return ls.flatMap((l, i) => (i === 0 ? inline(l, `${key}.${i}`) : [<br key={`${key}.br${i}`} />, ...inline(l, `${key}.${i}`)]));
}

const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;

/**
 * One text part as Markdown. Text with no block structure (one paragraph, no
 * list, heading, quote or fence) comes back inline, so marks around it stay on
 * the same line.
 */
export function markdown(text: string, key = "md"): JSX.Element {
  const all = text.split("\n");
  const blocky = all.some((l) => LIST.test(l) || /^#{1,4}\s/.test(l) || /^>\s?/.test(l) || l.startsWith("```")) || /\n\s*\n/.test(text.trim());
  if (!blocky) return <span class="md-inline">{lines(all, key)}</span>;
  const blocks: JSX.Element[] = [];
  let i = 0;
  // A part may begin or end mid-paragraph (a mark sits beside it): its edge paragraphs stay inline.
  while (i < all.length) {
    const l = all[i]!;
    const k = `${key}-${blocks.length}`;
    if (l.trim() === "") {
      i++;
      continue;
    }
    if (l.startsWith("```")) {
      const body: string[] = [];
      for (i++; i < all.length && !all[i]!.startsWith("```"); i++) body.push(all[i]!);
      i++;
      blocks.push(<pre key={k}><code>{body.join("\n")}</code></pre>);
    } else if (/^#{1,4}\s/.test(l)) {
      blocks.push(<div key={k} class="md-h">{inline(l.replace(/^#+\s/, ""), k)}</div>);
      i++;
    } else if (/^>\s?/.test(l)) {
      const body: string[] = [];
      for (; i < all.length && /^>\s?/.test(all[i]!); i++) body.push(all[i]!.replace(/^>\s?/, ""));
      blocks.push(<blockquote key={k}>{lines(body, k)}</blockquote>);
    } else if (LIST.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[][] = [];
      for (; i < all.length && (LIST.test(all[i]!) || (/^\s+\S/.test(all[i]!) && items.length > 0)); i++) {
        if (LIST.test(all[i]!)) items.push([all[i]!.replace(LIST, "")]);
        else items.at(-1)!.push(all[i]!.trim());
      }
      const lis = items.map((it, j) => <li key={j}>{lines(it, `${k}.${j}`)}</li>);
      blocks.push(ordered ? <ol key={k}>{lis}</ol> : <ul key={k}>{lis}</ul>);
    } else {
      const body: string[] = [];
      for (; i < all.length && all[i]!.trim() !== "" && !LIST.test(all[i]!) && !/^(#{1,4}\s|>|```)/.test(all[i]!); i++) body.push(all[i]!);
      blocks.push(<p key={k}>{lines(body, k)}</p>);
    }
  }
  return <div class="md">{blocks}</div>;
}
