import assert from "node:assert/strict";
import test from "node:test";
import { render } from "preact-render-to-string";
import { markdown } from "../src/client/app/markdown.js";

const html = (t: string): string => render(markdown(t));

test("markdown: inline stays inline; blocks, lists and emphasis render; no HTML gets through", () => {
  assert.equal(html("a **bold** and `code`\nnext"), '<span class="md-inline">a <strong>bold</strong> and <code>code</code><br/>next</span>');
  assert.match(html("I chose:\n\n- one\n- *two*"), /<p>I chose:<\/p><ul><li>one<\/li><li><em>two<\/em><\/li><\/ul>/);
  assert.match(html("1. a\n2. b"), /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(html("see [maps/isles](/d/maps/isles/)"), /<a href="\/d\/maps\/isles\/" target="_blank" rel="noreferrer">maps\/isles<\/a>/);
  assert.doesNotMatch(html("<img src=x onerror=alert(1)>"), /<img/);
  assert.doesNotMatch(html("[x](javascript:alert(1))"), /href="javascript/);
});
