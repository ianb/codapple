// A studio: works in one repository with separate histories, served under /d/<name>/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitPaths, headCommit, history, initStudio, initWork, studioWorks } from "../src/node/work.js";
import { serveStudio } from "../src/server/main.js";

test("works in a studio share its repository and keep their own histories", () => {
  const studio = initStudio(mkdtempSync(join(tmpdir(), "studio-")), "Mine");
  const a = initWork(join(studio, "a"), { kind: "map", title: "A", intention: "", width: 1200, height: 860 });
  const b = initWork(join(studio, "b"), { kind: "picture", title: "B", intention: "", width: 1000, height: 750 });
  writeFileSync(join(a, "sketch-tea.ts"), "// changed a\n");
  writeFileSync(join(b, "sketch-tea.ts"), "// changed b, not committed with a\n");
  const sha = commitPaths(a, "change a");
  assert.equal(headCommit(a), sha);
  assert.deepEqual(history(a).map((c) => c.subject), ["change a", 'init: fantasy map, "A"']);
  assert.deepEqual(history(b).map((c) => c.subject), ['init: picture, "B"']);
  assert.deepEqual(studioWorks(studio).map((w) => w.name).sort(), ["a", "b"]);
});

test("the studio's server: the front page, a new drawing, and the drawing's own routes", async () => {
  const studio = initStudio(mkdtempSync(join(tmpdir(), "studio-")), "Mine");
  const s = await serveStudio({ studio, port: 0, agent: "external", dev: false, quiet: true });
  try {
    const made = await fetch(`${s.url}new`, { method: "POST", body: new URLSearchParams({ title: "Harbor Town", kind: "map", intention: "a harbor" }), redirect: "manual" });
    assert.equal(made.status, 303);
    assert.equal(made.headers.get("location"), "/d/harbor-town/");
    const front = await (await fetch(s.url)).text();
    assert.match(front, /Harbor Town/);
    const work = (await (await fetch(`${s.url}d/harbor-town/api/work`)).json()) as { info: { title: string }; studio: string; entries: { type: string }[] };
    assert.equal(work.info.title, "Harbor Town");
    assert.equal(work.studio, "Mine");
    assert.equal(work.entries.filter((e) => e.type === "message").length, 1); // the intention, waiting for the agent
    assert.equal((await fetch(`${s.url}d/nope/api/work`)).status, 404);
  } finally {
    await s.close();
  }
});
