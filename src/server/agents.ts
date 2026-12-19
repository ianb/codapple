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
// - codex: the same with Codex (`codex exec`), in its sandbox; the codapple
//   server runs the commands that need the GPU or git for it.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Entry, Thread } from "../shared/journal.js";
import { authorLine, lastAgent, openThreads, plainText, threads } from "../shared/journal.js";
import { appendEntry, localDir, readInfo, readJournal, studioOf } from "../node/work.js";
import { agentGuide } from "../node/figure.js";
import { drawingFile, mediumOf } from "../shared/work.js";
import type { Logger } from "./log.js";
import type { AgentModel } from "../shared/protocol.js";

export type AgentName = "external" | "mock" | "claude" | "codex";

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
  status: (s: { running: boolean; detail?: string; networkSince?: number }) => void;
  mock?: MockOptions;
  /** The agent's standing instructions (a file); a drawing's by default. The studio agent has its own. */
  prompt?: string;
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

/** One step of a scripted agent: a codapple command, or a figure rewrite. */
export type MockStep =
  | { claim: true }
  | { progress: string }
  | { say: string }
  | { ask: string }
  | { done: string }
  | { decline: string }
  | { figure: (current: string, t: Thread) => string };

export type MockOptions = {
  /** Wait between steps, ms. Default 250, so a person watching sees each one. */
  delayMs?: number;
  /** The steps for a thread. Default: claim, progress, caption the figure with the request, done. */
  script?: (t: Thread) => MockStep[];
};

const CAPTION_START = "// codapple-mock-caption:start";
const CAPTION_END = "// codapple-mock-caption:end";

/** The default mock's figure change: a caption line naming the latest request, drawn at the bottom. */
export function captionFigure(current: string, text: string): string {
  const caption = JSON.stringify(`mock agent: ${text}`.slice(0, 120));
  const block = `${CAPTION_START}\nexport const MOCK_CAPTION: string = ${caption};\n${CAPTION_END}`;
  let next = current.includes(CAPTION_START) ? current.replace(new RegExp(`${CAPTION_START}[\\s\\S]*?${CAPTION_END}`), block) : `${current}\n${block}\n`;
  if (!next.includes("...labels, caption]")) {
    // Draw it: the starter's draw ends `return [d.background(...), ...layers, ...labels];`.
    next = next
      .replace("  return [d.background(", '  const caption = d.text(MOCK_CAPTION, { x: 16, y: size.height - 16 }, { fontSize: 16, fill: "#5a1d1d", valign: "bottom" });\n  return [d.background(')
      .replace("...labels];", "...labels, caption];");
  }
  return next;
}

/** The same caption in an SVG drawing: a <text> line at the bottom, replaced on each request. */
export function captionSvg(current: string, text: string): string {
  const caption = `mock agent: ${text}`.slice(0, 120).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const line = `<text id="codapple-mock-caption" x="16" y="98%" font-family="sans-serif" font-size="16" fill="#5a1d1d">${caption}</text>`;
  if (current.includes('id="codapple-mock-caption"')) return current.replace(/<text id="codapple-mock-caption"[\s\S]*?<\/text>/, line);
  return current.replace(/<\/svg>\s*$/, `  ${line}\n</svg>\n`);
}

/** What the default mock captions: the thread's latest request. */
function captionText(t: Thread): string {
  const last = [...t.messages].reverse().find((m) => m.by === "person");
  return last === undefined ? t.title : plainText(last);
}
const captionStep = (current: string, t: Thread): string => captionFigure(current, captionText(t));

export function defaultMockScript(t: Thread): MockStep[] {
  const text = captionText(t);
  return [
    { claim: true },
    { progress: `reading "${text.slice(0, 40)}"` },
    { figure: captionStep },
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
        // The drawing's own file: a figure, or an SVG (where the default caption step writes SVG).
        const medium = mediumOf(readInfo(ctx.dir));
        const path = join(ctx.dir, drawingFile(medium));
        const current = existsSync(path) ? readFileSync(path, "utf8") : "";
        writeFileSync(path, medium === "svg" && step.figure === captionStep ? captionSvg(current, captionText(t)) : step.figure(current, t));
        ctx.log.stream("agent", [{ at: new Date().toISOString(), adapter: "mock", thread: t.id, step: "figure" }]);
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
/** The drawing agent's instructions for a work: the shared ones, with its medium's file and how to draw in it. */
export function drawingPrompt(dir: string): string {
  const medium = mediumOf(readInfo(dir));
  const how = readFileSync(fileURLToPath(new URL(`./agent-prompt-${medium}.md`, import.meta.url)), "utf8").trim();
  return readFileSync(PROMPT, "utf8")
    .replaceAll("{{MEDIUM}}", medium === "svg" ? "a static SVG" : "a dapple figure")
    .replaceAll("{{FILE}}", `\`${drawingFile(medium)}\``)
    .replaceAll("{{DRAWING}}", () => how.replace("{{GUIDE}}", () => agentGuide()));
}
export const STUDIO_PROMPT = fileURLToPath(new URL("./studio-prompt.md", import.meta.url));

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

/**
 * How to run one headless agent CLI: its command line (fresh or resuming a
 * session), and how to read its JSON-lines output for the session id and
 * what it is doing.
 */
type AgentCli = {
  name: string;
  bin: string;
  /** Its arguments; `studio` is the studio folder the work is in, if any (the agent may read it all); `model` "" is its default. */
  args: (prompt: string, session: string, studio: string | null, model: string) => string[];
  env?: () => Record<string, string>;
  read: (r: Record<string, unknown>) => { session?: string; doing?: string | null; keep?: boolean };
};

/** Runs an agent CLI whenever a thread is open, resuming one session so it keeps its context. */
function cliAgent(ctx: AgentContext, cli: AgentCli): AgentAdapter {
  let child: ChildProcess | null = null;
  let sessionFile = join(localDir(ctx.dir), `${cli.name}-session`);
  let stopped = false;
  const start = (all: readonly Entry[]): void => {
    if (child !== null || stopped || openThreads(all).length === 0) return;
    const startedAt = new Date().toISOString();
    const session = existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : "";
    // The standing instructions, then what is waiting now (a resumed session already knows the rest).
    const prompt = `${ctx.prompt === undefined ? drawingPrompt(ctx.dir) : readFileSync(ctx.prompt, "utf8")}\n\nWaiting for you now:\n${openThreads(all).map((t) => { const last = t.messages.at(-1)!; return `- ${t.id} (from the ${authorLine(last)}): ${plainText(last).slice(0, 200)}`; }).join("\n")}\n`;
    const env = { ...process.env, PATH: `${shimDir(ctx.dir)}:${process.env["PATH"] ?? ""}`, ...(cli.env?.() ?? {}) };
    ctx.log.info(`agent.${cli.name}-start`, { resume: session !== "" });
    ctx.status({ running: true, detail: `${cli.name} is working` });
    const model = readModel(ctx.dir, cli.name);
    if (model !== "") ctx.log.info(`agent.${cli.name}-model`, { model });
    const proc = spawn(cli.bin, cli.args(prompt, session, studioOf(ctx.dir), model), { cwd: ctx.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    child = proc;
    let networkSince: number | undefined;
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
      const kept: Record<string, unknown>[] = [];
      for (const r of records) {
        const said = cli.read(r);
        if (said.session !== undefined) writeFileSync(sessionFile, said.session);
        if (cli.name === "codex" && codexReconnecting(r)) {
          if (networkSince === undefined) {
            networkSince = Date.now();
            ctx.log.warn("agent.network-wait", { networkSince });
            ctx.status({ running: true, networkSince });
          }
        } else if (said.doing != null || (networkSince !== undefined && /^(item|turn)\./.test(String(r["type"])))) {
          if (networkSince !== undefined) ctx.log.info("agent.activity-resumed", { waitedMs: Date.now() - networkSince });
          networkSince = undefined;
          ctx.status({ running: true, detail: said.doing ?? "working" });
        }
        if (said.keep !== false) kept.push(r);
      }
      ctx.log.stream("agent", kept.map((r) => ({ at: new Date().toISOString(), adapter: cli.name, ...r })));
    });
    proc.stderr?.on("data", (d: Buffer) => ctx.log.warn(`agent.${cli.name}-stderr`, { text: d.toString().slice(0, 500) }));
    proc.on("close", (code) => {
      child = null;
      ctx.log.info(`agent.${cli.name}-exit`, { code });
      ctx.status(code === 0 ? { running: false } : { running: false, detail: `${cli.name} exited ${code}` });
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

/** Headless Claude Code: may run codapple and edit files in the work, nothing else. */
const CLAUDE: AgentCli = {
  name: "claude",
  bin: "claude",
  args: (prompt, session, studio, model) => [
    "-p",
    prompt,
    ...(model === "" ? [] : ["--model", model]),
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    "acceptEdits",
    "--allowedTools",
    "Bash(codapple:*),Read,Edit,Write,Glob,Grep",
    ...(session === "" ? [] : ["--resume", session]),
    // In a studio: the whole studio, so it can read the other drawings and the shared instructions.
    ...(studio === null ? [] : ["--add-dir", studio]),
  ],
  read: (r) => ({
    ...(r["type"] === "system" && r["subtype"] === "init" && typeof r["session_id"] === "string" ? { session: r["session_id"] } : {}),
    doing: activity(r),
    // Thinking-token counts arrive many times a second and say nothing.
    keep: !(r["type"] === "system" && r["subtype"] === "thinking_tokens"),
  }),
};

// Only an explicit retry from the CLI establishes a network wait. A
// slow command or one failed websocket attempt can still be healthy.
export function codexReconnecting(event: Record<string, unknown>): boolean {
  return event["type"] === "error" && typeof event["message"] === "string"
    && /^(?:reconnecting\b|waiting for network\b)/i.test(event["message"].trim());
}

/** What a Codex JSON event says it is doing, in a few words. */
export function codexActivity(r: Record<string, unknown>): string | null {
  if (r["type"] !== "item.started" && r["type"] !== "item.completed") return null;
  const item = (r["item"] ?? {}) as { type?: string; command?: string; changes?: { path?: string }[] };
  switch (item.type) {
    case "command_execution": {
      // Codex wraps each command in a login shell: show the command itself.
      const cmd = String(item.command ?? "").replace(/^\S*bash -lc '(.*)'$/s, "$1");
      return `running ${cmd.slice(0, 60)}`;
    }
    case "file_change":
      return `writing ${item.changes?.map((c) => String(c.path ?? "").split("/").pop()).join(", ") || "a file"}`;
    case "agent_message":
    case "reasoning":
      return "thinking aloud";
    default:
      return null;
  }
}

/**
 * Codex (`codex exec`), in its workspace-write sandbox: it writes only in the
 * work, and reaches the network only for the codapple server, which runs
 * render and done for it (the sandbox hides the GPU and keeps .git read-only).
 */
function codexCli(dir: string): AgentCli {
  const sandbox = ["-c", 'sandbox_mode="workspace-write"', "-c", "sandbox_workspace_write.network_access=true", "--skip-git-repo-check", "--json"];
  return {
    name: "codex",
    bin: "codex",
    args: (prompt, session, _studio, model) => {
      const opts = [...sandbox, ...(model === "" ? [] : ["-m", model])];
      return session === "" ? ["exec", ...opts, "-C", dir, prompt] : ["exec", "resume", ...opts, session, prompt];
    },
    env: () => {
      const info = JSON.parse(readFileSync(join(localDir(dir), "server.json"), "utf8")) as { url: string };
      return { CODAPPLE_SERVER: info.url.replace(/\/$/, "") };
    },
    read: (r) => ({
      ...(r["type"] === "thread.started" && typeof r["thread_id"] === "string" ? { session: r["thread_id"] } : {}),
      doing: codexActivity(r),
    }),
  };
}

// --- which model -------------------------------------------------------------

/**
 * The models an engine offers, for the page's menu: Claude's aliases, and
 * the models Codex lists in its own cache. The first, id "", is the engine's
 * default (its own configuration's choice).
 */
export function agentModels(engine: string): AgentModel[] {
  if (engine === "claude") return [{ id: "", label: "default" }, ...["fable", "opus", "sonnet", "haiku"].map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1) }))];
  if (engine !== "codex") return [];
  const home = join(homedir(), ".codex");
  let fallback = "";
  try {
    fallback = /^model\s*=\s*"([^"]+)"/m.exec(readFileSync(join(home, "config.toml"), "utf8"))?.[1] ?? "";
  } catch {
    // no config: Codex's own default
  }
  let listed: AgentModel[] = [];
  try {
    const cache = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")) as { models?: { slug: string; display_name?: string; visibility?: string }[] };
    listed = (cache.models ?? []).filter((m) => m.visibility === "list").map((m) => ({ id: m.slug, label: m.display_name ?? m.slug }));
  } catch {
    // no cache yet: only the default
  }
  return [{ id: "", label: fallback === "" ? "default" : `default (${fallback})` }, ...listed];
}

/**
 * Note the agent in the journal when it differs from the last one noted (a
 * new engine, or a model chosen): the conversation shows a break there.
 */
export function noteAgent(dir: string, engine: string): void {
  if (engine !== "claude" && engine !== "codex") return;
  const model = readModel(dir, engine);
  const last = lastAgent(readJournal(dir));
  if (last !== undefined && last.engine === engine && last.model === model) return;
  const label = agentModels(engine).find((m) => m.id === model)?.label ?? model;
  appendEntry(dir, { type: "agent", by: "person", engine, model, label });
}

const modelFile = (dir: string, engine: string): string => join(localDir(dir), `${engine}-model`);

/** The model chosen for this folder's agent ("" for the engine's default). */
export function readModel(dir: string, engine: string): string {
  const f = modelFile(dir, engine);
  return existsSync(f) ? readFileSync(f, "utf8").trim() : "";
}

/** Choose this folder's model; the agent's next run uses it (its session carries on). */
export function writeModel(dir: string, engine: string, model: string): void {
  if (!agentModels(engine).some((m) => m.id === model)) throw new Error(`no model "${model}" for ${engine}`);
  mkdirSync(localDir(dir), { recursive: true });
  writeFileSync(modelFile(dir, engine), model);
}

export function makeAgent(name: AgentName, ctx: AgentContext): AgentAdapter {
  switch (name) {
    case "external":
      ctx.status({ running: false, detail: "an outside agent runs codapple wait" });
      return { onEntries: () => {}, kick: () => {}, stop: async () => {} };
    case "mock":
      return mockAgent(ctx);
    case "claude":
      return cliAgent(ctx, CLAUDE);
    case "codex":
      return cliAgent(ctx, codexCli(ctx.dir));
    default:
      throw new Error(`unknown agent "${String(name)}" (external, mock, claude, codex)`);
  }
}
