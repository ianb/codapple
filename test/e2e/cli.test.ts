// These real CLI runs need Dawn or a loopback server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { renameSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StateEntry, MessageEntry } from "../../src/shared/journal.js";
import { appendEntry, readJournal, history, initStudio, initWork, readInfo } from "../../src/node/work.js";
import { serve, serveStudio } from "../../src/server/main.js";

const studio = (): string => initStudio(mkdtempSync(join(tmpdir(), "studio-")), "Mine");
const bin = new URL("../../bin/codapple.js", import.meta.url).pathname;
const make = () => initWork(mkdtempSync(join(tmpdir(), "codapple-cli-")), { kind: "map", title: "Test", intention: "", width: 400, height: 300 });

test("done verifies the figure and its manifest, commits and accepts", () => {
  const work = make();
  const run = (args: string[]) => execFileSync(process.execPath, [bin, ...args], { cwd: work, encoding: "utf8" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
  const journal = () => readJournal(work);
  const thread = run(["tell", "the coast"]).trim();
  run(["claim", thread]);
  execFileSync("sh", ["-c", "echo '// edit' >> figure.ts"], { cwd: work });
  const before = git("rev-parse", "HEAD");
  assert.equal(run(["done", thread, "drew the coast"]).trim(), `${thread}: done`);
  const head = git("rev-parse", "HEAD");
  assert.notEqual(head, before);
  assert.match(git("log", "-1", "--format=%B"), /^drew the coast\n\nThread /);
  const done = journal().filter((e): e is StateEntry => e.type === "state" && e.action === "done");
  assert.equal(done.length, 1);
  assert.equal(done[0]!.commit, head);
  // What was done is an agent message in the thread, with the done commit.
  const said = journal().filter((e): e is MessageEntry => e.type === "message" && e.by === "agent").at(-1)!;
  assert.deepEqual(said.parts, [{ text: "drew the coast" }]);
  assert.equal(said.commit, head);

  assert.equal(run(["accept", thread]).trim(), `${thread}: resolved`);
});

const VIEW_FIGURE = `import type { DrawTools, AcceptsDecl, ParamValues } from "@ianb/dapple";
const WORK = { width: 400, height: 300 };
export const size = WORK;
export const accepts = { params: { view: { type: "text", default: "", panel: false } } } as const satisfies AcceptsDecl;
export function draw(d: DrawTools<typeof accepts>, _m: undefined, p: ParamValues<typeof accepts.params>) {
  const [x, y, scale] = p.view === "" ? [0, 0, 1] : (p.view.split(" ").map(Number) as [number, number, number]);
  return d.group({ translate: [-x * scale, -y * scale], scale }, [d.rect(0, 0, 400, 300, { fill: "#cfe8ff" }), d.rect(100, 100, 100, 100, { fill: "#e03131" })]);
}
`;

test("render --view uses the requested window", () => {
  const work = make();
  const run = (args: string[]) => execFileSync(process.execPath, [bin, ...args], { cwd: work, encoding: "utf8" });
  const original = readFileSync(join(work, "figure.ts"), "utf8");
  writeFileSync(join(work, "figure.ts"), VIEW_FIGURE);
  try {
    const snapshot = run(["render", "--view", "80 80 3", "--size", "300x200"]).trim().split("\n")[0]!;
    const png = readFileSync(snapshot);
    // The PNG's own size, from its header: the window, not the work.
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [300, 200]);
  } finally {
    writeFileSync(join(work, "figure.ts"), original);
  }
});

test("resize: the size and the figure's WORK line change together, in one commit", () => {
  const dir = initWork(mkdtempSync(join(tmpdir(), "resize-")), { kind: "map", title: "R", intention: "", width: 1200, height: 860 });
  const cli = (args: string[]): string => execFileSync(process.execPath, [join(import.meta.dirname, "../..", "bin", "codapple.js"), ...args], { cwd: dir, encoding: "utf8" });
  assert.throws(() => cli(["resize", "12x9000"]), /100 to 8000/);
  assert.match(cli(["resize", "1600x900"]), /^1600x900; commit/);
  assert.equal(readInfo(dir).width, 1600);
  assert.equal(readInfo(dir).height, 900);
  assert.match(readFileSync(join(dir, "figure.ts"), "utf8"), /^const WORK = \{ width: 1600, height: 900 \};$/m);
  assert.equal(history(dir)[0]!.subject, "resize to 1600×900 (was 1200×860)");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }), "");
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
    const song = served.url + "d/maps/harbor/assets/sample.mp3";
    writeFileSync(join(s, "maps/harbor/assets/sample.mp3"), "0123456789");
    const segment = await fetch(song, { headers: { Range: "bytes=3-6" } });
    assert.equal(segment.status, 206);
    assert.equal(segment.headers.get("content-type"), "audio/mpeg");
    assert.equal(segment.headers.get("content-range"), "bytes 3-6/10");
    assert.equal(await segment.text(), "3456");
    assert.equal((await fetch(song, { headers: { Range: "bytes=10-" } })).status, 416);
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

test("the studio survives agent status updates while a drawing awaits its generated size", async () => {
  const s = studio();
  initWork(join(s, "ready"), { kind: "map", medium: "svg", title: "Ready", intention: "", width: 400, height: 300 });
  const dir = join(s, "pending");
  mkdirSync(dir);
  writeFileSync(join(dir, "journal.jsonl"), "");
  const manifest = { title: "Park", hosts: { codapple: { kind: "map", intention: "" } } };
  const file = join(dir, "dapple.json");
  writeFileSync(file, JSON.stringify(manifest));

  // The external adapter reports status synchronously during startup.
  const server = await serveStudio({ studio: s, port: 0, agent: "external", dev: false, quiet: true });
  const controller = new AbortController();
  try {
    const response = await fetch(server.url + "studio/events", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const paths = async (): Promise<string[]> => {
      while (!buffer.includes("\n\n")) {
        const { done, value } = await reader.read();
        assert.ok(!done);
        buffer += value;
      }
      const end = buffer.indexOf("\n\n");
      const state = JSON.parse(buffer.slice(6, end));
      buffer = buffer.slice(end + 2);
      return state.works.map((w: { path: string }) => w.path).sort();
    };
    assert.deepEqual(await paths(), ["ready"]);
    writeFileSync(file, JSON.stringify({ ...manifest, size: { width: 400, height: 300 } }));
    assert.deepEqual(await paths(), ["pending", "ready"]);
  } finally {
    controller.abort();
    await server.close();
  }
});

test("an agent reply recovers a changed drawing even without a file notification or connected page", async () => {
  const work = join(mkdtempSync(join(tmpdir(), "reply-refresh-")), "work");
  initWork(work, { kind: "picture", medium: "svg", title: "Test", intention: "", width: 400, height: 300 });
  const server = await serve({ work, port: 0, agent: "external", dev: false, quiet: true });
  try {
    const version = async () => (await (await fetch(server.url + "api/work")).json() as { figure: { version: string } }).figure.version;
    const previous = await version();
    // The watcher stays on the old directory. Only the journal poll can see this reply.
    renameSync(work, work + "-old");
    cpSync(work + "-old", work, { recursive: true });
    writeFileSync(join(work, "drawing.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><circle r="12"/></svg>');
    appendEntry(work, { type: "message", id: "reply", thread: "chat", by: "agent", parts: [{ text: "Added a circle." }], marks: [] });
    const deadline = Date.now() + 8000;
    while (await version() === previous && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    assert.notEqual(await version(), previous);
    assert.match(readFileSync(join(work, ".codapple/logs/server.jsonl"), "utf8"), /"event":"figure.check".*"reason":"reply".*"changed":true/);
  } finally {
    await server.close();
  }
});
