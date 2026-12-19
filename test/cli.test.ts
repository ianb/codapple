import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Entry, MessageEntry } from "../src/shared/journal.js";

const BIN = new URL("../bin/codapple.js", import.meta.url).pathname;
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

let root: string;
let work: string;

function run(args: string[], cwd = work): string {
  return execFileSync(process.execPath, [BIN, ...args], { cwd, env, encoding: "utf8" });
}
function fail(args: string[]): { status: number | null; stderr: string } {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: work, env, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr };
}
function journal(): Entry[] {
  return readFileSync(join(work, "journal.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
}
const git = (...args: string[]): string => execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();

let thread: string;

before(() => {
  root = mkdtempSync(join(tmpdir(), "codapple-cli-"));
  work = join(root, "w");
  run(["init", work, "--medium", "dapple", "--kind", "map", "--intention", "a map of islands"], root);
  thread = (JSON.parse(run(["wait", "--timeout", "1"]).trim().split("\n")[0]!) as { thread: string }).thread;
});
after(() => rmSync(root, { recursive: true, force: true }));

test("init makes a commit and a first person message from the intention", () => {
  assert.match(git("log", "--format=%s"), /^init: fantasy map, "w"$/);
  const [first, ...rest] = journal();
  assert.equal(rest.length, 0);
  const m = first as MessageEntry;
  assert.equal(m.type, "message");
  assert.equal(m.by, "person");
  assert.deepEqual(m.parts, [{ text: "a map of islands" }]);
  assert.equal(m.commit, git("rev-parse", "HEAD"));
});

test("wait prints the open thread as a JSON line", () => {
  const line = JSON.parse(run(["wait", "--timeout", "1"]).trim()) as Record<string, unknown>;
  assert.deepEqual(line, { thread, state: "open", title: "a map of islands", last: { by: "person", text: "a map of islands" } });
});

test("read mentions the guidance and the threads", () => {
  const out = run(["read"]);
  assert.match(out, /guidance: .*For a broad idea, prepare a canvas and palette for the person to direct next/);
  assert.match(out, /intention: a map of islands/);
  assert.match(out, /^accepts: {"time":"none"} summary: false$/m);
  assert.doesNotMatch(out, /pnpm dapple (manifest|run)/);
  assert.match(out, /threads not resolved: 1/);
  assert.ok(out.includes(`${thread} [open] a map of islands`));
});

test("the lifecycle: claim, say, ask, reply, close", () => {
  assert.equal(run(["claim", thread]).trim(), `${thread}: working`);
  assert.equal(run(["say", "--thread", thread, "starting on the coast"]).trim(), thread);
  // wait skips a thread that is being worked on.
  assert.equal(run(["wait", "--timeout", "1"]).trim(), "timeout: nothing open");

  assert.equal(run(["ask", thread, "which", "island", "is", "the", "capital?"]).trim(), `${thread}: question`);
  assert.match(run(["thread", thread]), /agent: which island is the capital\?/);

  const reply = run(["reply", thread, "the big one {point 400,300}"]);
  assert.equal(reply.trim(), `${thread}: open`);
  assert.equal((JSON.parse(run(["wait", "--timeout", "1"]).trim()) as { state: string }).state, "open");

  run(["claim", thread]);
  assert.equal(run(["close", thread]).trim(), `${thread}: resolved`);
});

test("claim on a resolved thread fails with exit 1 and a clear message", () => {
  const r = fail(["claim", thread]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), `codapple: cannot claim ${thread}: it is resolved (claim takes open)`);
});

test("an unknown thread id exits 1 with a clear message", () => {
  const r = fail(["accept", "nope"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no thread nope/);
});

test("tell stores inline marks; log and thread show them", () => {
  const id = run(["tell", "a castle {point 300,200} and a road {path 300,200 420,260}"]).trim();
  const m = journal().find((e): e is MessageEntry => e.type === "message" && e.thread === id)!;
  assert.equal(m.by, "person");
  assert.deepEqual(m.marks.map((k) => k.shape), [
    { kind: "point", at: [300, 200] },
    { kind: "path", points: [[300, 200], [420, 260]] },
  ]);
  assert.equal(m.parts.length, 4);
  assert.match(run(["thread", id]), /person: a castle \[1\]\{point 300,200\} and a road \[2\]\{path 300,200 420,260\}/);
  assert.match(run(["read"]), /threads not resolved: 1/);
});

test("a bad mark exits 1 with the markup error", () => {
  const r = fail(["tell", "oops {point x,y}"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^codapple: "x,y" is not x,y/);
});

test("a thread the agent starts waits on the person, so wait does not hand it back", () => {
  const id = run(["say", "I could add a sea serpent"]).trim();
  assert.match(run(["thread", id]), /\[done\]/);
  assert.doesNotMatch(run(["wait", "--timeout", "1"]), new RegExp(id));
});

test("ask on a thread that is not open or working fails before writing anything", () => {
  const id = run(["tell", "a lighthouse"]).trim();
  run(["close", id]);
  const before = journal().length;
  const r = fail(["ask", id, "which island?"]);
  assert.equal(r.status, 1);
  assert.equal(journal().length, before);
});

test("release puts a working thread back; close resolves from any state", () => {
  const id = run(["tell", "a harbor"]).trim();
  run(["claim", id]);
  assert.equal(run(["release", id]).trim(), `${id}: open`);
  assert.equal(run(["close", id]).trim(), `${id}: resolved`);
});

test("done refuses a figure that does not render, and commits nothing", () => {
  const id = run(["tell", "break it"]).trim();
  run(["claim", id]);
  execFileSync("sh", ["-c", "echo 'export const broken: number = \"no\";' >> figure.ts"], { cwd: work });
  const head = git("rev-parse", "HEAD");
  const r = fail(["done", id, "broke it"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not render/);
  assert.equal(git("rev-parse", "HEAD"), head);
  execFileSync("git", ["checkout", "figure.ts"], { cwd: work, env });
});

test("render --view: a figure without a view setting is refused", () => {
  const r = fail(["render", "--view", "0 0 2"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not draw views/);
  assert.match(fail(["render", "--view", "0 0"]).stderr, /--view takes "x y scale"/);
});

test("done refuses while a drawing sits inside this one, and says how to make one", () => {
  const id = run(["tell", "make an SVG copy"]).trim();
  run(["claim", id]);
  execFileSync("sh", ["-c", "mkdir -p copy && echo '{}' > copy/work.json"], { cwd: work });
  try {
    const r = fail(["done", id, "made a copy"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /copy is a drawing inside this one.*codapple studio new/s);
  } finally {
    rmSync(join(work, "copy"), { recursive: true, force: true });
  }
  run(["release", id]);
});

test("strokes: a thread's strokes and labels in full, numbered as the person sees them", () => {
  const t = run(["tell", "a range [1]{paint mountains 36px 10,10 20,12 30,9} along here{/1}, called {label 25,5 The Teeth}, and not here {erase land 20px 50,50}"]).trim();
  const lines = run(["strokes", t]).trim().split("\n");
  assert.equal(lines[0], "[");
  const items = JSON.parse(lines.join("\n")) as Record<string, unknown>[];
  assert.deepEqual(
    items.map(({ message: _m, ...rest }) => rest),
    [
      { n: 1, layer: "mountains", size: 36, points: [[10, 10], [20, 12], [30, 9]] },
      { n: 2, label: "The Teeth", at: [25, 5] },
      { n: 3, layer: "land", size: 20, erase: true, points: [[50, 50]] },
    ],
  );
  // One per line, so a part is easy to take.
  assert.equal(lines.length, 5);
  run(["close", t]);
});

test("codex activity: the command inside Codex's login-shell wrapper, files written", async () => {
  const { codexActivity, codexReconnecting } = await import("../src/server/agents.js");
  assert.ok(codexReconnecting({ type: "error", message: "Reconnecting... waiting for network (Connection failed: error sending request)" }));
  assert.ok(!codexReconnecting({ type: "item.completed", message: "Reconnecting..." }));
  assert.ok(!codexReconnecting({ type: "error", message: "Invalid model" }));
  assert.equal(codexActivity({ type: "item.started", item: { type: "command_execution", command: "/opt/homebrew/bin/bash -lc 'codapple show t-1'" } }), "running codapple show t-1");
  assert.equal(codexActivity({ type: "item.completed", item: { type: "file_change", changes: [{ path: "/w/figure.ts" }] } }), "writing figure.ts");
  assert.equal(codexActivity({ type: "turn.started" }), null);
});
