// Agent adapters: who answers the person. Every adapter acts through the
// same `codapple` commands an outside agent uses, so the interface is the
// same whoever is on the other end.
//
// - external: nothing runs here; an agent outside (a Claude Code session
//   running `codapple wait` under Monitor) does the work.
// - mock: a scripted agent for tests and demos. It runs real `codapple`
//   commands as child processes, step by step.
// - claude: runs headless Claude Code (`claude -p`) in the work whenever a
//   thread is open, resuming one session so it keeps its context.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Entry, Thread } from "../shared/journal.js";
import { openThreads, plainText, threads } from "../shared/journal.js";
import { appendEntry, localDir, readJournal, SKETCH_FILE } from "../node/work.js";
import type { Logger } from "./log.js";

export type AgentName = "external" | "mock" | "claude";

export type AgentAdapter = {
  /** New journal entries arrived (`all` is the whole journal). */
  onEntries: (entries: readonly Entry[], all: readonly Entry[]) => void;
  /** Look for open threads now (at start, or when asked). */
  kick: (all: readonly Entry[]) => void;
  stop: () => Promise<void>;
};

export type AgentContext = {
  dir: string;
  log: Logger;
  status: (s: { running: boolean; detail?: string }) => void;
  mock?: MockOptions;
};

export const CODAPPLE_BIN = fileURLToPath(new URL("../../bin/codapple.js", import.meta.url));

/** A folder holding a `codapple` executable, for an agent's PATH. */
export function shimDir(dir: string): string {
  const bin = localDir(dir, "bin");
  const shim = join(bin, "codapple");
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${CODAPPLE_BIN}" "$@"\n`);
  chmodSync(shim, 0o755);
  return bin;
}

/** Run one `codapple` command in the work; resolves with its output. */
export function codapple(dir: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CODAPPLE_BIN, ...args], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    child.on("close", (code) => done({ code: code ?? 1, out: out.trim() }));
  });
}

// --- mock ---------------------------------------------------------------------

/** One step of a scripted agent: a codapple command, or a sketch rewrite. */
export type MockStep =
  | { claim: true }
  | { progress: string }
  | { say: string }
  | { ask: string }
  | { done: string }
  | { decline: string }
  | { sketch: (current: string, t: Thread) => string };

export type MockOptions = {
  /** Wait between steps, ms. Default 250, so a person watching sees each one. */
  delayMs?: number;
  /** The steps for a thread. Default: claim, progress, caption the sketch with the request, done. */
  script?: (t: Thread) => MockStep[];
};

const CAPTION_START = "// codapple-mock-caption:start";
const CAPTION_END = "// codapple-mock-caption:end";

/** The default mock's sketch change: a caption line naming the latest request, drawn at the bottom. */
export function captionSketch(current: string, text: string): string {
  const caption = JSON.stringify(`mock agent: ${text}`.slice(0, 120));
  const block = `${CAPTION_START}\nexport const MOCK_CAPTION: string = ${caption};\n${CAPTION_END}`;
  let next = current.includes(CAPTION_START) ? current.replace(new RegExp(`${CAPTION_START}[\\s\\S]*?${CAPTION_END}`), block) : `${current}\n${block}\n`;
  if (!next.includes("...labels, caption]")) {
    // Draw it: the starter's draw ends `return [v.background(...), ...layers, ...labels];`.
    next = next
      .replace("  return [v.background(", '  const caption = v.text(MOCK_CAPTION, { x: 16, y: canvas.height - 16 }, { size: 16, fill: "#5a1d1d", valign: "bottom" });\n  return [v.background(')
      .replace("...labels];", "...labels, caption];");
  }
  return next;
}

export function defaultMockScript(t: Thread): MockStep[] {
  const last = [...t.messages].reverse().find((m) => m.by === "person");
  const text = last === undefined ? t.title : plainText(last);
  return [
    { claim: true },
    { progress: `reading "${text.slice(0, 40)}"` },
    { sketch: (current) => captionSketch(current, text) },
    { done: `captioned the picture with "${text.slice(0, 60)}"` },
  ];
}

function mockAgent(ctx: AgentContext): AgentAdapter {
  const delay = ctx.mock?.delayMs ?? 250;
  const script = ctx.mock?.script ?? defaultMockScript;
  const busy = new Set<string>();
  let stopped = false;
  let queue = Promise.resolve();
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  const run = async (t: Thread): Promise<void> => {
    ctx.status({ running: true, detail: `mock: ${t.id}` });
    for (const step of script(t)) {
      if (stopped) return;
      await sleep(delay);
      let args: string[] | null = null;
      if ("claim" in step) args = ["claim", t.id];
      else if ("progress" in step) args = ["progress", step.progress, "--thread", t.id];
      else if ("say" in step) args = ["say", step.say, "--thread", t.id];
      else if ("ask" in step) args = ["ask", t.id, step.ask];
      else if ("done" in step) args = ["done", t.id, step.done];
      else if ("decline" in step) args = ["decline", t.id, step.decline];
      else {
        const path = join(ctx.dir, SKETCH_FILE);
        writeFileSync(path, step.sketch(existsSync(path) ? readFileSync(path, "utf8") : "", t));
        ctx.log.stream("agent", [{ at: new Date().toISOString(), adapter: "mock", thread: t.id, step: "sketch" }]);
        continue;
      }
      const r = await codapple(ctx.dir, args);
      ctx.log.stream("agent", [{ at: new Date().toISOString(), adapter: "mock", thread: t.id, args, code: r.code, out: r.out }]);
      if (r.code !== 0) ctx.log.warn("agent.mock-step-failed", { args, out: r.out });
    }
    ctx.status({ running: false });
  };

  const look = (all: readonly Entry[]): void => {
    for (const t of openThreads(all)) {
      if (busy.has(t.id)) continue;
      busy.add(t.id);
      queue = queue.then(() => run(t)).finally(() => busy.delete(t.id));
    }
  };
  return {
    onEntries: (_e, all) => look(all),
    kick: look,
    stop: async () => {
      stopped = true;
      await queue;
    },
  };
}

// --- claude -------------------------------------------------------------------

const PROMPT = fileURLToPath(new URL("./agent-prompt.md", import.meta.url));

/** What a stream-json record says the agent is doing, in a few words, for the page's status line. */
export function activity(r: Record<string, unknown>): string | null {
  if (r["type"] !== "assistant") return null;
  const content = (r["message"] as { content?: { type: string; name?: string; input?: Record<string, unknown> }[] } | undefined)?.content ?? [];
  const use = content.findLast((c) => c.type === "tool_use");
  if (use === undefined) return content.some((c) => c.type === "text") ? "thinking aloud" : null;
  const input = use.input ?? {};
  const file = typeof input["file_path"] === "string" ? String(input["file_path"]).split("/").pop() : undefined;
  switch (use.name) {
    case "Bash":
      return `running ${String(input["command"] ?? "").slice(0, 60)}`;
    case "Read":
      return `reading ${file ?? "a file"}`;
    case "Edit":
    case "Write":
      return `writing ${file ?? "a file"}`;
    default:
      return `using ${use.name ?? "a tool"}`;
  }
}

function claudeAgent(ctx: AgentContext): AgentAdapter {
  let child: ChildProcess | null = null;
  let sessionFile = join(localDir(ctx.dir), "claude-session");
  let stopped = false;
  const start = (all: readonly Entry[]): void => {
    if (child !== null || stopped || openThreads(all).length === 0) return;
    const startedAt = new Date().toISOString();
    const session = existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : "";
    const args = [
      "-p",
      // The standing instructions, then what is waiting now (a resumed session already knows the rest).
      `${readFileSync(PROMPT, "utf8")}\n\nWaiting for you now:\n${openThreads(all).map((t) => `- ${t.id}: ${plainText(t.messages.at(-1)!).slice(0, 200)}`).join("\n")}\n`,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "acceptEdits",
      "--allowedTools",
      "Bash(codapple:*),Read,Edit,Write,Glob,Grep",
      ...(session === "" ? [] : ["--resume", session]),
    ];
    const env = { ...process.env, PATH: `${shimDir(ctx.dir)}:${process.env["PATH"] ?? ""}` };
    ctx.log.info("agent.claude-start", { resume: session !== "" });
    ctx.status({ running: true, detail: "claude is working" });
    const proc = spawn("claude", args, { cwd: ctx.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    child = proc;
    let buffer = "";
    proc.stdout?.on("data", (d: Buffer) => {
      buffer += d.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      const records = lines.filter((l) => l.trim() !== "").map((l) => {
        try {
          return JSON.parse(l) as Record<string, unknown>;
        } catch {
          return { raw: l };
        }
      });
      for (const r of records) {
        if (r["type"] === "system" && r["subtype"] === "init" && typeof r["session_id"] === "string") writeFileSync(sessionFile, r["session_id"]);
        const doing = activity(r);
        if (doing !== null) ctx.status({ running: true, detail: doing });
      }
      // Thinking-token counts arrive many times a second and say nothing.
      const kept = records.filter((r) => !(r["type"] === "system" && r["subtype"] === "thinking_tokens"));
      ctx.log.stream("agent", kept.map((r) => ({ at: new Date().toISOString(), adapter: "claude", ...r })));
    });
    proc.stderr?.on("data", (d: Buffer) => ctx.log.warn("agent.claude-stderr", { text: d.toString().slice(0, 500) }));
    proc.on("close", (code) => {
      child = null;
      ctx.log.info("agent.claude-exit", { code });
      ctx.status(code === 0 ? { running: false } : { running: false, detail: `claude exited ${code}` });
      // A thread it left working goes back to open, so it is not stuck.
      for (const t of threads(readJournal(ctx.dir)).values()) {
        if (t.state === "working") appendEntry(ctx.dir, { type: "state", thread: t.id, by: "agent", action: "release", to: "open", note: "the agent stopped before finishing" });
      }
      // Start again only for threads that changed since this run began: one it skipped would loop forever.
      const all = readJournal(ctx.dir);
      const changed = openThreads(all).filter((t) => t.updated > startedAt);
      if (code === 0 && changed.length > 0) start(all);
      else if (openThreads(all).length > 0) ctx.log.warn("agent.left-open", { threads: openThreads(all).map((t) => t.id) });
    });
  };
  return {
    onEntries: (_e, all) => start(all),
    kick: start,
    stop: async () => {
      stopped = true;
      child?.kill();
      sessionFile = "";
    },
  };
}

export function makeAgent(name: AgentName, ctx: AgentContext): AgentAdapter {
  switch (name) {
    case "external":
      ctx.status({ running: false, detail: "an outside agent runs codapple wait" });
      return { onEntries: () => {}, kick: () => {}, stop: async () => {} };
    case "mock":
      return mockAgent(ctx);
    case "claude":
      return claudeAgent(ctx);
    default:
      throw new Error(`unknown agent "${String(name)}" (external, mock, claude)`);
  }
}
