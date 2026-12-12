import assert from "node:assert/strict";
import { test } from "node:test";
import { resizeSvg, svgProblem, svgStarter } from "../src/node/svg.js";
import { kindOf } from "../src/shared/kinds.js";

test("svgProblem: well-formed, an <svg> root, and self-contained", () => {
  assert.equal(svgProblem(svgStarter(kindOf("map"), 400, 300)), null);
  assert.equal(svgProblem('<?xml version="1.0"?>\n<!-- a note -->\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'), null);
  assert.match(svgProblem('<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>') ?? "", /not well-formed XML: line 1/);
  assert.match(svgProblem("<html></html>") ?? "", /root element must be <svg>, not <html>/);
  assert.match(svgProblem('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>') ?? "", /<script>/);
  assert.match(svgProblem('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png"/></svg>') ?? "", /file on the web/);
});

test("resizeSvg sets the root's width, height and viewBox, and nothing else", () => {
  const before = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300"/></svg>';
  assert.equal(resizeSvg(before, 800, 500), '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><rect width="400" height="300"/></svg>');
  // A root without them gets them.
  assert.equal(resizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>', 200, 100), '<svg viewBox="0 0 200 100" height="100" width="200" xmlns="http://www.w3.org/2000/svg"><g/></svg>');
});
