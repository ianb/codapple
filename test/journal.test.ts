import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { annotations, appendEntry, readJournal, transition } from "../src/journal.js";

const CLI = new URL("../bin/codapple.js", import.meta.url).pathname;

function work(): string {
  const dir = join(mkdtempSync(join(tmpdir(), "codapple-")), "w");
  run(tmpdir(), ["init", dir]);
  return dir;
}

function run(cwd: string, args: string[]): string {
  return execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

test("the lifecycle folds from the journal, and each action is checked", () => {
  const dir = mkdtempSync(join(tmpdir(), "codapple-j-"));
  appendEntry(dir, { type: "annotate", by: "person", id: "a1", place: { kind: "work" }, text: "older" }, null);
  let a = annotations(readJournal(dir)).get("a1")!;
  assert.equal(a.state, "open");
  assert.throws(() => transition(a, "accept", "person"), /cannot accept a1: it is open/);
  assert.throws(() => transition(a, "claim", "person"), /the agent's to take/);
  appendEntry(dir, { type: "state", by: "agent", id: "a1", action: "done", to: transition(a, "done", "agent"), text: "aged it" }, "abc");
  a = annotations(readJournal(dir)).get("a1")!;
  assert.equal(a.state, "done");
  assert.equal(a.doneCommit, "abc");
  assert.deepEqual(a.thread.map((m) => [m.by, m.action, m.text]), [["agent", "done", "aged it"]]);
});

test("a torn last line is skipped; a bad line in the middle is an error", () => {
  const dir = mkdtempSync(join(tmpdir(), "codapple-j-"));
  appendEntry(dir, { type: "progress", by: "agent", text: "one" }, null);
  writeFileSync(join(dir, "journal.jsonl"), `${readJournal(dir).map((e) => JSON.stringify(e)).join("\n")}\n{"type":"pro`);
  assert.equal(readJournal(dir).length, 1);
  writeFileSync(join(dir, "journal.jsonl"), `{"type":"pro\n{"type":"progress"}\n`);
  assert.throws(() => readJournal(dir), /journal.jsonl:1 is not JSON/);
});

test("done commits the work and names that commit", () => {
  const dir = work();
  const id = run(dir, ["annotate", "a lighthouse", "--at", "50,60"]);
  assert.match(run(dir, ["wait", "--timeout", "1"]), new RegExp(`"id":"${id}"`));
  run(dir, ["claim", id]);
  assert.equal(run(dir, ["wait", "--timeout", "1"]), "timeout: nothing open");
  writeFileSync(join(dir, "sketch-tea.ts"), "// lighthouse\n");
  run(dir, ["done", id, "drew it"]);
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  assert.equal(annotations(readJournal(dir)).get(id)!.doneCommit, head);
  assert.match(execFileSync("git", ["log", "-1", "--format=%B"], { cwd: dir, encoding: "utf8" }), /done a-\w+: drew it\n\nFor: a lighthouse/);
});
