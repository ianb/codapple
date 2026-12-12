// A studio: drawings in one repository with their own histories, managed by
// `codapple studio …` commands, served under /d/<path>/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEntry, codeAt, commitPaths, readJournal, headCommit, history, initStudio, initWork, readInfo } from "../src/node/work.js";
import { listWorks, runStudio } from "../src/node/studio.js";
import { author, authorLine } from "../src/shared/journal.js";
import { serveStudio } from "../src/server/main.js";

const studio = (): string => initStudio(mkdtempSync(join(tmpdir(), "studio-")), "Mine");

test("works in a studio share its repository and keep their own histories", () => {
  const s = studio();
  const a = initWork(join(s, "a"), { kind: "map", title: "A", intention: "", width: 1200, height: 860 });
  const b = initWork(join(s, "b"), { kind: "picture", title: "B", intention: "", width: 1000, height: 750 });
  writeFileSync(join(a, "sketch-tea.ts"), "// changed a\n");
  writeFileSync(join(b, "sketch-tea.ts"), "// changed b, not committed with a\n");
  const sha = commitPaths(a, "change a");
  assert.equal(headCommit(a), sha);
  assert.deepEqual(history(a).map((c) => c.subject), ["change a", 'init: fantasy map, "A"']);
  assert.deepEqual(history(b).map((c) => c.subject), ['init: picture, "B"']);
  assert.deepEqual(listWorks(s).map((w) => w.path).sort(), ["a", "b"]);
});

test("studio new: a drawing is made as a dapple sketch or an SVG, and must say which", () => {
  const s = studio();
  assert.throws(() => runStudio(s, ["new", "Plain"]), /new needs --medium dapple\|svg/);
  assert.throws(() => runStudio(s, ["new", "Plain", "--medium", "png"]), /new needs --medium/);
  assert.match(runStudio(s, ["new", "Barn", "--medium", "svg", "--kind", "picture"]), /^made barn/);
  const dir = join(s, "barn");
  assert.equal(readInfo(dir).medium, "svg");
  assert.ok(!existsSync(join(dir, "sketch-tea.ts")));
  assert.match(readFileSync(join(dir, "drawing.svg"), "utf8"), /<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1000" height="750" viewBox="0 0 1000 750">/);
  assert.match(runStudio(s, ["list"]), /barn {2}"Barn" {2}picture, svg/);
});

test("studio commands: new, a move into a group keeps history and old code, copy, rename, remove", () => {
  const s = studio();
  assert.match(runStudio(s, ["new", "Harbor", "Town", "--medium", "dapple", "--kind", "map", "--intention", "a harbor"]), /^made harbor-town/);
  const first = join(s, "harbor-town");
  writeFileSync(join(first, "sketch-tea.ts"), "// the harbor, drawn\n");
  const drawn = commitPaths(first, "drew the harbor");
  runStudio(s, ["mv", "harbor-town", "maps/harbor"]);
  const moved = join(s, "maps", "harbor");
  assert.ok(!existsSync(first));
  assert.deepEqual(readInfo(moved).formerly, ["harbor-town"]);
  // The move is all in its commit: nothing of the old folder left staged.
  assert.equal(execFileSync("git", ["status", "--porcelain", "--", "harbor-town"], { cwd: s, encoding: "utf8" }), "");
  // History follows the move, and code from before it can still be read back.
  assert.deepEqual(history(moved).map((c) => c.subject), ["move harbor-town to maps/harbor", "drew the harbor", 'init: fantasy map, "Harbor Town"']);
  const into = mkdtempSync(join(tmpdir(), "at-"));
  assert.ok(codeAt(moved, drawn!, into).includes("sketch-tea.ts"));
  assert.equal(readFileSync(join(into, "sketch-tea.ts"), "utf8"), "// the harbor, drawn\n");
  // A drawing does not go inside a drawing.
  assert.throws(() => runStudio(s, ["new", "Inner", "--medium", "dapple", "--path", "maps/harbor/inner"]), /drawings do not go inside drawings/);
  runStudio(s, ["cp", "maps/harbor", "maps/harbor-night", "--title", "Harbor at night"]);
  assert.equal(readInfo(join(s, "maps", "harbor-night")).title, "Harbor at night");
  assert.equal(readFileSync(join(s, "maps", "harbor-night", "journal.jsonl"), "utf8"), "");
  runStudio(s, ["rename", "maps/harbor", "The", "Harbor"]);
  assert.equal(readInfo(moved).title, "The Harbor");
  runStudio(s, ["rm", "maps/harbor-night"]);
  assert.deepEqual(listWorks(s).map((w) => w.path), ["maps/harbor"]);
  assert.match(runStudio(s, ["tell", "maps/harbor", "add", "a", "lighthouse"]), /^told maps\/harbor/);
  assert.equal(listWorks(s)[0]!.open, 2); // the intention and the request
  // The drawing's agent is told who wrote it: never shown as the person's own words.
  const shown = execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "codapple.js"), "log"], { cwd: moved, encoding: "utf8" });
  assert.match(shown, /studio agent, for the person: add a lighthouse/);
  assert.doesNotMatch(shown, /  person: add a lighthouse/);
  assert.match(shown, /studio agent, for the person: a harbor/); // the intention, too
});

test("the studio's server: state, the person's message, commands, and a drawing's own routes", async () => {
  const s = studio();
  const served = await serveStudio({ studio: s, port: 0, agent: "external", dev: false, quiet: true });
  try {
    const run = async (args: string[]): Promise<{ out?: string; error?: string }> =>
      (await (await fetch(`${served.url}api/studio/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ args }) })).json()) as { out?: string; error?: string };
    assert.match((await run(["new", "Harbor", "--medium", "svg", "--path", "maps/harbor"])).out ?? "", /made maps\/harbor/);
    assert.match((await run(["rm", "nope"])).error ?? "", /no drawing at nope/);
    const work = (await (await fetch(`${served.url}d/maps/harbor/api/work`)).json()) as { info: { title: string }; studio: string };
    assert.equal(work.info.title, "Harbor");
    assert.equal(work.studio, "Mine");
    assert.equal((await fetch(`${served.url}d/maps/harbor`, { redirect: "manual" })).headers.get("location"), "/d/maps/harbor/");
    assert.equal((await fetch(`${served.url}d/nope/api/work`)).status, 404);
    // Moving an open drawing closes it first; it opens again at its new path.
    assert.match((await run(["mv", "maps/harbor", "harbor"])).out ?? "", /moved/);
    assert.equal((await fetch(`${served.url}d/harbor/api/work`)).status, 200);
    await fetch(`${served.url}api/studio/message`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "start a map" }) });
    const journal = readFileSync(join(s, "journal.jsonl"), "utf8");
    assert.match(journal, /start a map/);
    assert.match(await (await fetch(`${served.url}template/map`)).text(), /const WORK =/);
  } finally {
    await served.close();
  }
});

test("who a message is from: the studio agent's words for the person are labelled as its", () => {
  assert.equal(author({ by: "person" }), "person");
  assert.equal(author({ by: "agent" }), "agent");
  assert.equal(author({ by: "person", via: "studio" }), "studio agent, for the person");
});

test("a spoken message reaches the agent as a transcript, with the live transcript beside it", () => {
  const dir = initWork(mkdtempSync(join(tmpdir(), "spoken-")), { kind: "map", title: "S", intention: "", width: 1200, height: 860 });
  appendEntry(dir, { type: "message", id: "m-1", thread: "t-1", by: "person", parts: [{ text: "Put a pier by Barrow." }], marks: [], speech: { live: "put a peer by varrow", stt: "parakeet" } });
  const shown = execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "codapple.js"), "log"], { cwd: dir, encoding: "utf8" });
  assert.match(shown, /person, spoken \(transcribed by parakeet; wording may be misheard, punctuation added by the transcriber\): Put a pier by Barrow\./);
  assert.match(shown, /live transcript heard: "put a peer by varrow"/);
  assert.equal(authorLine({ by: "person" }), "person");
});

test("resize: the size and the sketch's WORK line change together, in one commit", () => {
  const dir = initWork(mkdtempSync(join(tmpdir(), "resize-")), { kind: "map", title: "R", intention: "", width: 1200, height: 860 });
  const cli = (args: string[]): string => execFileSync(process.execPath, [join(import.meta.dirname, "..", "bin", "codapple.js"), ...args], { cwd: dir, encoding: "utf8" });
  assert.throws(() => cli(["resize", "12x9000"]), /100 to 8000/);
  assert.match(cli(["resize", "1600x900"]), /^1600x900; commit/);
  assert.equal(readInfo(dir).width, 1600);
  assert.equal(readInfo(dir).height, 900);
  assert.match(readFileSync(join(dir, "sketch-tea.ts"), "utf8"), /^const WORK = \{ width: 1600, height: 900 \};$/m);
  assert.equal(history(dir)[0]!.subject, "resize to 1600×900 (was 1200×860)");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "");
});

test("the agent's model is chosen per folder, from the engine's list", async () => {
  const { agentModels, readModel, writeModel } = await import("../src/server/agents.js");
  const dir = mkdtempSync(join(tmpdir(), "model-"));
  assert.deepEqual(agentModels("claude").map((m) => m.id), ["", "fable", "opus", "sonnet", "haiku"]);
  assert.equal(agentModels("codex")[0]!.id, "");
  assert.equal(readModel(dir, "claude"), "");
  writeModel(dir, "claude", "sonnet");
  assert.equal(readModel(dir, "claude"), "sonnet");
  assert.equal(readModel(dir, "codex"), "");
  assert.throws(() => writeModel(dir, "claude", "gpt-nope"), /no model/);
});

test("a new engine or model is noted in the journal once, where it changed", async () => {
  const { noteAgent, writeModel } = await import("../src/server/agents.js");
  const dir = initWork(mkdtempSync(join(tmpdir(), "note-")), { kind: "map", title: "N", intention: "", width: 1200, height: 860 });
  const notes = (): string[] => readJournal(dir).filter((e) => e.type === "agent").map((e) => (e.type === "agent" ? `${e.engine}/${e.model}` : ""));
  noteAgent(dir, "claude");
  noteAgent(dir, "claude");
  noteAgent(dir, "external");
  assert.deepEqual(notes(), ["claude/"]);
  writeModel(dir, "claude", "haiku");
  noteAgent(dir, "claude");
  noteAgent(dir, "codex");
  assert.deepEqual(notes(), ["claude/", "claude/haiku", "codex/"]);
});

test("init refuses a drawing inside a drawing, and inside a studio points to studio new", () => {
  const s = studio();
  runStudio(s, ["new", "Outer", "--medium", "dapple"]);
  assert.throws(() => initWork(join(s, "outer", "inner"), { kind: "map", medium: "svg", title: "I", intention: "", width: 400, height: 300 }), /outer is a drawing: drawings do not go inside drawings/);
  const r = spawnSync(process.execPath, [new URL("../bin/codapple.js", import.meta.url).pathname, "init", join(s, "loose"), "--medium", "svg"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is in a studio: make the drawing with codapple studio new/);
  assert.ok(!existsSync(join(s, "loose")));
});
