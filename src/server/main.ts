// codapple serve: the local server for one work. It serves the page, pushes
// every change in the work's folder to it over one EventSource, takes the
// page's messages (strokes and all) and recordings, bundles the agent's sketch for the
// page to run, and runs an agent adapter (agents.ts). The folder stays the
// truth: the CLI and the agent can change it at any time, and the watcher
// passes the change on.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { existsSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import type { FSWatcher } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import type { Entry, MessageEntry } from "../shared/journal.js";
import { CHAT_THREAD, parseJournal, replyAction, threads, transition } from "../shared/journal.js";
import type { AgentStatus, ClientLogRecord, PostAction, PostMessage, ServerEvent, SketchState, WorkSnapshot } from "../shared/protocol.js";
import {
  JOURNAL_FILE,
  SKETCH_FILE,
  appendEntry,
  commitPaths,
  journalAt,
  findWork,
  headCommit,
  history,
  initWork,
  localDir,
  newId,
  readInfo,
  readJournal,
  codeAt,
} from "../node/work.js";
import { kindOf } from "../shared/kinds.js";
import type { Logger } from "./log.js";
import { makeLogger } from "./log.js";
import { buildSketch, clientBundler } from "./bundle.js";
import type { ClientBundle } from "./bundle.js";
import type { AgentAdapter, AgentName } from "./agents.js";
import { codapple, makeAgent } from "./agents.js";
import { transcribe } from "./transcribe.js";

export type ServeOptions = {
  work: string;
  port: number;
  agent: AgentName;
  /** Rebuild the page's code when its source changes and tell open pages to reload. */
  dev: boolean;
  quiet?: boolean;
  /** Options for the mock agent (tests). */
  mock?: import("./agents.js").MockOptions;
};

export type Served = {
  url: string;
  port: number;
  work: string;
  log: Logger;
  agent: AgentAdapter;
  /** Ask the open pages for their state (the first to answer wins). */
  askPage: (what: "state" | "log", timeoutMs?: number) => Promise<unknown>;
  close: () => Promise<void>;
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
};

async function body(req: IncomingMessage, limit = 64 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function json<T>(req: IncomingMessage): Promise<T> {
  try {
    return JSON.parse((await body(req)).toString("utf8")) as T;
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
}

function send(res: ServerResponse, status: number, data: unknown, type = "application/json"): void {
  const text = typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(text);
}

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="5" cy="6" r="4" fill="#e6d6a8"/><circle cx="11" cy="10" r="4" fill="#9fc3d6"/></svg>`;

const PAGE = (title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")} · codapple</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/app.css"></head>
<body><div id="app"></div><script type="module" src="/app.js"></script></body></html>`;

export async function serve(opts: ServeOptions): Promise<Served> {
  const dir = opts.work;
  const log = makeLogger(localDir(dir, "logs"), { quiet: opts.quiet ?? false });
  const clients = new Set<ServerResponse>();
  const waiting = new Map<string, (data: unknown) => void>();

  const broadcast = (event: ServerEvent): void => {
    const text = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of clients) c.write(text);
    if (event.type !== "hello") log.debug("push", { type: event.type, clients: clients.size });
  };

  // --- the page's code -----------------------------------------------------
  const client: ClientBundle = await clientBundler({
    watch: opts.dev,
    onBuild: (build, errors) => {
      if (errors.length > 0) log.error("client.build-failed", { errors });
      else log.info("client.built", { build });
      if (errors.length === 0) broadcast({ type: "reload", build });
    },
  });

  // --- the sketch ----------------------------------------------------------
  let sketch: SketchState = { version: "" };
  const sketchDir = localDir(dir, "sketches");
  const sketchCode = (version: string): string | null => {
    const file = join(sketchDir, `${version}.js`);
    return /^[0-9a-f]{12}$/.test(version) && existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  let building: Promise<void> | null = null;
  let again = false;
  const rebuildSketch = async (): Promise<void> => {
    if (building !== null) {
      again = true;
      return building;
    }
    building = (async () => {
      do {
        again = false;
        const started = Date.now();
        const result = await buildSketch(join(dir, SKETCH_FILE));
        if (result.ok) {
          const version = createHash("sha256").update(result.code).digest("hex").slice(0, 12);
          writeFileSync(join(sketchDir, `${version}.js`), result.code);
          sketch = { version };
          log.info("sketch.built", { version, ms: Date.now() - started });
        } else {
          // The last good drawing stays up; the error is shown beside it.
          sketch = { version: sketch.version, error: result.error };
          log.warn("sketch.build-failed", { version: sketch.version, error: result.error });
        }
        broadcast({ type: "sketch", sketch });
      } while (again);
    })().finally(() => {
      building = null;
    });
    return building;
  };
  await rebuildSketch();

  // The drawing as of a commit, for history: the commit's code written out and
  // bundled like the live sketch, kept by content hash with it. A commit never
  // changes, so each is built once.
  const sketchesAt = new Map<string, Promise<SketchState | null>>();
  const sketchAt = (sha: string): Promise<SketchState | null> => {
    let p = sketchesAt.get(sha);
    if (p === undefined) {
      p = (async () => {
        const into = localDir(dir, join("at", sha));
        const files = codeAt(dir, sha, into);
        if (!files.includes(SKETCH_FILE)) return null;
        const started = Date.now();
        const result = await buildSketch(join(into, SKETCH_FILE));
        rmSync(into, { recursive: true, force: true });
        if (!result.ok) {
          log.warn("sketch.at-failed", { sha, error: result.error });
          return { version: "", error: result.error };
        }
        const version = createHash("sha256").update(result.code).digest("hex").slice(0, 12);
        writeFileSync(join(sketchDir, `${version}.js`), result.code);
        log.info("sketch.at", { sha: sha.slice(0, 7), version, ms: Date.now() - started });
        return { version };
      })();
      sketchesAt.set(sha, p);
    }
    return p;
  };

  // --- the agent -----------------------------------------------------------
  let agentStatus: AgentStatus = { adapter: opts.agent, running: false };
  const agent = makeAgent(opts.agent, {
    dir,
    log,
    status: (s) => {
      agentStatus = { adapter: opts.agent, ...s };
      broadcast({ type: "agent", agent: agentStatus });
    },
    ...(opts.mock === undefined ? {} : { mock: opts.mock }),
  });

  // --- watching the folder -------------------------------------------------
  // A bad journal line or a missing file is logged, not fatal: the next change tries again.
  const safely = (where: string, f: () => void): void => {
    try {
      f();
    } catch (error) {
      log.error("watch.failed", { where, error: String(error) });
    }
  };
  let journalOffset = existsSync(join(dir, JOURNAL_FILE)) ? statSync(join(dir, JOURNAL_FILE)).size : 0;
  let journalCount = readJournal(dir).length;
  let lastHead = headCommit(dir);
  const readNewEntries = (): void => {
    const path = join(dir, JOURNAL_FILE);
    const size = statSync(path).size;
    if (size < journalOffset) {
      // Replaced, not appended: read it all again (pages skip what they have by index).
      journalOffset = 0;
      journalCount = 0;
    }
    if (size === journalOffset) return;
    const text = readFileSync(path).subarray(journalOffset, size).toString("utf8");
    // Only whole lines: a torn last line waits for the next change.
    const end = text.lastIndexOf("\n");
    if (end < 0) return;
    journalOffset += Buffer.byteLength(text.slice(0, end + 1));
    const entries = parseJournal(text.slice(0, end + 1));
    if (entries.length === 0) return;
    for (const e of entries) log.info("journal", summarize(e));
    broadcast({ type: "entries", from: journalCount, entries });
    journalCount += entries.length;
    agent.onEntries(entries, readJournal(dir));
    const head = headCommit(dir);
    if (head !== lastHead) {
      lastHead = head;
      broadcast({ type: "history", history: history(dir) });
    }
  };
  let sketchTimer: ReturnType<typeof setTimeout> | undefined;
  const watchers: FSWatcher[] = [
    watch(dir, (_event, name) => {
      if (name === JOURNAL_FILE) safely("watch", readNewEntries);
      else if (name !== null && name.endsWith("-tea.ts") && !name.startsWith("codapple-")) {
        clearTimeout(sketchTimer);
        sketchTimer = setTimeout(() => void rebuildSketch(), 60);
      }
    }),
  ];
  // fs.watch can miss events; a slow poll is the backstop for the journal.
  const poll = setInterval(() => safely("poll", readNewEntries), 1500);

  // --- requests --------------------------------------------------------------
  const workId = createHash("sha256").update(dir).digest("hex").slice(0, 12);
  const snapshot = (): WorkSnapshot => ({ id: workId, info: readInfo(dir), entries: readJournal(dir), history: history(dir), sketch, agent: agentStatus });

  const routes = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    if (method === "GET" && (path === "/" || path === "/index.html")) return send(res, 200, PAGE(readInfo(dir).title), "text/html");
    if (method === "GET" && (path === "/app.js" || path === "/app.css")) {
      const out = client.output(path.slice(1));
      if (out === undefined) throw new HttpError(503, `${path} is not built: ${client.errors().join("; ") || "building"}`);
      return send(res, 200, out, TYPES[extname(path)]);
    }
    if (method === "GET" && path === "/sketch.js") {
      const code = sketchCode(url.searchParams.get("v") ?? sketch.version);
      if (code === null) throw new HttpError(404, `no sketch build ${url.searchParams.get("v") ?? ""}`);
      return send(res, 200, code, "text/javascript");
    }
    if (method === "GET" && path === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      safely("hello", readNewEntries); // so what the snapshot holds is not broadcast again
      res.write(`data: ${JSON.stringify({ type: "hello", build: client.build(), work: snapshot() } satisfies ServerEvent)}\n\n`);
      clients.add(res);
      log.info("page.connected", { pages: clients.size });
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping);
        clients.delete(res);
        log.info("page.disconnected", { pages: clients.size });
      });
      return;
    }
    if (method === "GET" && path === "/favicon.ico") return send(res, 200, FAVICON, "image/svg+xml");
    if (method === "GET" && path === "/api/work") return send(res, 200, snapshot());
    if (method === "GET" && path === "/api/kind") return send(res, 200, kindOf(readInfo(dir).kind));
    if (method === "GET" && path.startsWith("/api/at/")) {
      // The work as of a commit: its journal and drawing, for stepping through history.
      const sha = path.slice("/api/at/".length);
      if (!/^[0-9a-f]{4,40}$/.test(sha)) throw new HttpError(400, "not a commit");
      return send(res, 200, { entries: journalAt(dir, sha), sketch: await sketchAt(sha) });
    }
    if (method === "GET" && path.startsWith("/assets/")) {
      const file = normalize(join(dir, decodeURIComponent(path)));
      if (!file.startsWith(join(dir, "assets")) || !existsSync(file)) throw new HttpError(404, "no such asset");
      return send(res, 200, readFileSync(file), TYPES[extname(file)] ?? "application/octet-stream");
    }
    if (method === "POST" && path === "/api/message") {
      const post = await json<PostMessage>(req);
      const existing = post.thread === undefined ? undefined : threads(readJournal(dir)).get(post.thread);
      const thread = existing?.id ?? (post.thread === CHAT_THREAD ? CHAT_THREAD : newId("t"));
      const entry = appendEntry(dir, {
        type: "message",
        id: newId("m"),
        thread,
        by: "person",
        parts: post.parts,
        marks: post.marks,
        ...(post.speech === undefined ? {} : { speech: post.speech }),
      }) as MessageEntry;
      const action = existing === undefined ? null : replyAction(existing.state);
      if (existing !== undefined && action !== null) {
        appendEntry(dir, { type: "state", thread, by: "person", action, to: transition(existing, action, "person") });
      }
      readNewEntries();
      return send(res, 200, { thread, id: entry.id });
    }
    if (method === "POST" && path === "/api/action") {
      const post = await json<PostAction>(req);
      if (post.action !== "accept" && post.action !== "close") throw new HttpError(400, `the page may accept or close, not ${String(post.action)}`);
      const t = threads(readJournal(dir)).get(post.thread);
      if (t === undefined) throw new HttpError(404, `no thread ${post.thread}`);
      appendEntry(dir, { type: "state", thread: t.id, by: "person", action: post.action, to: transition(t, post.action, "person") });
      readNewEntries();
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/api/audio") {
      const audio = await body(req);
      const type = String(req.headers["content-type"] ?? "audio/webm");
      const result = await transcribe(dir, audio, type, log);
      return send(res, 200, result);
    }
    if (method === "POST" && path === "/api/client-log") {
      const records = await json<ClientLogRecord[]>(req);
      log.stream("client", records);
      for (const r of records) if (r.kind === "error") log.warn("page.error", { session: r.session, data: r.data });
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/api/dev/answer") {
      const { id, data } = await json<{ id: string; data: unknown }>(req);
      waiting.get(id)?.(data);
      waiting.delete(id);
      return send(res, 200, { ok: true });
    }
    if (method === "GET" && path === "/api/dev/page") {
      const what = url.searchParams.get("what") === "log" ? "log" : "state";
      return send(res, 200, await askPage(what));
    }
    if (method === "POST" && path === "/api/cli") {
      // For a sandboxed agent: the commands that need the GPU or git, run here. Only those two, as argv (no shell).
      const req2 = JSON.parse((await body(req)).toString()) as { args?: unknown; cwd?: unknown };
      const args = Array.isArray(req2.args) && req2.args.every((a) => typeof a === "string") ? (req2.args as string[]) : [];
      if (args[0] !== "render" && args[0] !== "done") throw new HttpError(400, "only render and done run here");
      const cwd = typeof req2.cwd === "string" && (req2.cwd === dir || req2.cwd.startsWith(`${dir}/`)) ? req2.cwd : dir;
      log.info("agent.cli", { args: args.slice(0, 2) });
      return send(res, 200, await codapple(cwd, args));
    }
    if (method === "POST" && path === "/api/agent/kick") {
      agent.kick(readJournal(dir));
      return send(res, 200, agentStatus);
    }
    throw new HttpError(404, `no route ${method} ${path}`);
  };

  const askPage = async (what: "state" | "log", timeoutMs = 4000): Promise<unknown> => {
    if (clients.size === 0) throw new HttpError(409, "no page is open");
    const id = randomBytes(4).toString("hex");
    const answer = new Promise<unknown>((resolveAnswer, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new HttpError(504, "no page answered"));
      }, timeoutMs);
      waiting.set(id, (data) => {
        clearTimeout(timer);
        resolveAnswer(data);
      });
    });
    broadcast({ type: "dev-request", id, what });
    return answer;
  };

  const server: Server = createServer((req, res) => {
    routes(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (status >= 500) log.error("request.failed", { url: req.url, status, message, stack: error instanceof Error ? error.stack : undefined });
      else log.warn("request.refused", { url: req.url, status, message });
      if (!res.headersSent) send(res, status, { error: message });
      else res.end();
    });
  });
  await new Promise<void>((done) => server.listen(opts.port, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : opts.port;
  const url = `http://localhost:${port}/`;
  writeFileSync(join(localDir(dir), "server.json"), JSON.stringify({ url, port, pid: process.pid, agent: opts.agent }));
  log.info("serving", { url, work: dir, agent: opts.agent, dev: opts.dev });
  agent.kick(readJournal(dir));

  return {
    url,
    port,
    work: dir,
    log,
    agent,
    askPage,
    close: async () => {
      clearInterval(poll);
      clearTimeout(sketchTimer);
      for (const w of watchers) w.close();
      for (const c of clients) c.end();
      await agent.stop();
      await client.dispose();
      // Close the open connections first: a page's event stream stays open, and server.close() waits for them all.
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await closed;
    },
  };
}

function summarize(e: Entry): Record<string, unknown> {
  switch (e.type) {
    case "message":
      return { type: e.type, by: e.by, thread: e.thread, parts: e.parts.length, marks: e.marks.length };
    case "state":
      return { type: e.type, by: e.by, thread: e.thread, action: e.action, to: e.to };
    case "progress":
      return { type: e.type, text: e.text };
    case "paint":
      return { type: e.type, summary: e.summary };
  }
}

/** `codapple serve [work] [--port n] [--agent …] [--dev] [--init kind]`. */
export async function serveCommand(argv: string[]): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      port: { type: "string" },
      agent: { type: "string" },
      dev: { type: "boolean" },
      init: { type: "string" },
    },
  });
  const target = resolve(positionals[0] ?? ".");
  if (v.init !== undefined && !existsSync(join(target, "work.json"))) {
    const kind = kindOf(v.init);
    initWork(target, { kind: kind.id, title: "Untitled", intention: "", width: kind.size[0], height: kind.size[1] });
  }
  const work = findWork(target);
  const agentName = (v.agent ?? "external") as AgentName;
  const served = await serve({ work, port: Number(v.port ?? 5310), agent: agentName, dev: v.dev === true });
  console.log(`codapple: ${served.url}  (work ${work}, agent ${agentName})`);
  const stop = (): void => {
    // A restart must not hang on anything still open: exit within a few seconds regardless.
    setTimeout(() => process.exit(0), 3000).unref();
    void served.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
