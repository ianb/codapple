// codapple serve: the local server for one work. It serves the page, pushes
// every change in the work's folder to it over one EventSource, takes the
// page's messages (strokes and all) and recordings, bundles the agent's figure for the
// page to run, and runs an agent adapter (agents.ts). The folder stays the
// truth: the CLI and the agent can change it at any time, and the watcher
// passes the change on.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { lstatSync, mkdirSync, renameSync, readdirSync, createReadStream, existsSync, realpathSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import type { FSWatcher } from "node:fs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import type { Entry, MessageEntry } from "../shared/journal.js";
import { CHAT_THREAD, parseJournal, replyAction, threads, transition } from "../shared/journal.js";
import type { AgentStatus, ClientLogRecord, DeletePreset, PostAction, PostMessage, SavePreset, ServerEvent, FigureState, WorkSnapshot } from "../shared/protocol.js";
import {
  JOURNAL_FILE,
  FIGURE_FILE, isWork, SVG_INFO,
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
  initStudio,
  STUDIO_FILE,
} from "../node/work.js";
import type { StudioWork } from "../node/studio.js";
import { listWorks, runStudio, template, touches } from "../node/studio.js";
import { KINDS, kindOf } from "../shared/kinds.js";
import type { Logger } from "./log.js";
import { makeLogger } from "./log.js";
import { buildFigure, clientBundler, resolverStamp, headless } from "./bundle.js";
import { checkedMarks, deletePreset, keepFigureState, presetInputs, savePreset, siblingInputs } from "./moments.js";
import { MANIFEST, lastSnapshot } from "../node/figure.js";
import { svgProblem } from "../node/svg.js";
import { drawingFile, mediumOf } from "../shared/work.js";
import type { ClientBundle } from "./bundle.js";
import type { AgentAdapter, AgentName } from "./agents.js";
import { agentModels, codapple, makeAgent, noteAgent, readModel, STUDIO_PROMPT, writeModel } from "./agents.js";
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
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".webm": "audio/webm",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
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

// A media element may request just the bytes around a seek position.
function sendAudio(req: IncomingMessage, res: ServerResponse, file: string, type: string): void {
  const size = statSync(file).size;
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  const start = !range ? 0 : range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range?.[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
  if (start > end || !Number.isSafeInteger(start)) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  res.writeHead(range ? 206 : 200, {
    "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": end - start + 1,
    "Cache-Control": "no-store",
    ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
  });
  const stream = createReadStream(file, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy()).pipe(res);
}

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="5" cy="6" r="4" fill="#e6d6a8"/><circle cx="11" cy="10" r="4" fill="#9fc3d6"/></svg>`;

const PAGE = (title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")} · codapple</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="app.css"></head>
<body><div id="app"></div><script type="module" src="app.js"></script></body></html>`;

/** One work, open: its routes (paths relative to its base), its agent, and how to close it. */
type OpenWork = {
  routes: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  log: Logger;
  agent: AgentAdapter;
  askPage: Served["askPage"];
  close: () => Promise<void>;
};

/** Serve one work on its own: its page at the root. */
export async function serve(opts: ServeOptions): Promise<Served> {
  let open: OpenWork | null = null;
  const server = listenWith((req, res) => (open === null ? Promise.reject(new HttpError(503, "starting")) : open.routes(req, res)), () => open?.log ?? null);
  const port = await listen(server, opts.port);
  const url = `http://localhost:${port}/`;
  const w = await openWork({ ...opts, base: url, studio: null }).catch(async error => {
    await closeServer(server);
    throw error;
  });
  open = w;
  return { url, port, work: opts.work, log: w.log, agent: w.agent, askPage: w.askPage, close: async () => {
    await w.close();
    await closeServer(server);
  } };
}

export type Studio = { url: string; port: number; dir: string; agent: AgentAdapter; close: () => Promise<void> };

/** What the studio's page shows: its drawings, its conversation with the studio agent, and the kinds a drawing can be. */
export type StudioState = {
  title: string;
  works: StudioWork[];
  entries: Entry[];
  agent: AgentStatus;
  kinds: { id: string; title: string; size: [number, number]; layers: { id: string; label: string; color: string }[] }[];
};

/**
 * Serve a studio: a folder of works in one repository. The front page lists
 * the drawings beside a conversation with the studio agent, which makes,
 * moves and removes them; each drawing's page is at /d/<path>/, opened (its
 * own agent started) on its first visit and kept open after.
 */
export async function serveStudio(opts: Omit<ServeOptions, "work"> & { studio: string }): Promise<Studio> {
  const dir = resolve(opts.studio);
  const title = (): string => (JSON.parse(readFileSync(join(dir, STUDIO_FILE), "utf8")) as { title?: string }).title ?? "Studio";
  const log = makeLogger(localDir(dir, "logs"), { quiet: opts.quiet ?? false });
  const works = new Map<string, Promise<OpenWork>>();
  let base = "";
  const openPath = (path: string): Promise<OpenWork> => {
    let w = works.get(path);
    if (w === undefined) {
      w = openWork({ ...opts, work: join(dir, ...path.split("/")), base: `${base}d/${path}/`, studio: title() });
      works.set(path, w);
      w.catch(() => works.delete(path));
    }
    return w;
  };
  const closePath = async (path: string): Promise<void> => {
    const w = works.get(path);
    if (w === undefined) return;
    works.delete(path);
    await (await w.catch(() => null))?.close();
  };
  /** The drawing a /d/… path names, and the rest of the path within it. */
  const workOf = (parts: string[]): { path: string; rest: string } | null => {
    for (let i = 1; i <= parts.length; i++) {
      const path = parts.slice(0, i).join("/");
      if (!/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/.test(path)) return null;
      if (isWork(join(dir, ...parts.slice(0, i)))) return { path, rest: `/${parts.slice(i).join("/")}` };
    }
    return null;
  };

  // --- the page's code (the studio's own page; each drawing bundles its own) -------
  const client: ClientBundle = await clientBundler({
    watch: opts.dev,
    onBuild: (_build, errors) => {
      if (errors.length > 0) log.error("client.build-failed", { errors });
    },
  });

  // --- the studio agent and what the page sees -----------------------------------
  const pages = new Set<ServerResponse>();
  let agentStatus: AgentStatus = { adapter: opts.agent, running: false };
  const withModel = (s: AgentStatus): AgentStatus => ({ ...s, model: readModel(dir, opts.agent), models: agentModels(opts.agent) });
  let unreadable = new Set<string>();
  const drawings = () => {
    const skipped = new Set<string>();
    const works = listWorks(dir, (path, error) => {
      skipped.add(path);
      if (!unreadable.has(path)) log.warn("studio.drawing-unreadable", { path, message: String(error) });
    });
    unreadable = skipped;
    return works;
  };
  const state = (): StudioState => ({
    title: title(),
    works: drawings(),
    entries: readJournal(dir),
    agent: withModel(agentStatus),
    kinds: Object.values(KINDS).map((k) => ({ id: k.id, title: k.title, size: k.size, layers: k.layers.map((l) => ({ id: l.id, label: l.label, color: l.color })) })),
  });
  let shown = "";
  const push = (): void => {
    // Agent status callbacks run outside the HTTP request error handler.
    // Keep the last snapshot on a failed scan and retry on the next poll.
    try {
      const text = JSON.stringify(state());
      if (text === shown) return;
      shown = text;
      for (const p of pages) p.write(`data: ${text}\n\n`);
    } catch (error) {
      log.warn("studio.push-failed", { message: String(error) });
    }
  };
  noteAgent(dir, opts.agent);
  const agent = makeAgent(opts.agent, {
    dir,
    log,
    prompt: STUDIO_PROMPT,
    status: (s) => {
      agentStatus = { adapter: opts.agent, ...s };
      push();
    },
  });
  // Drawings change on their own (their agents work): look again every couple of seconds.
  const poll = setInterval(push, 2000);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const path = url.pathname;
    if (method === "GET" && path === "/") return send(res, 200, STUDIO_PAGE(title()), "text/html");
    if (method === "GET" && (path === "/studio.js" || path === "/studio.css")) {
      const out = client.output(path.slice(1));
      if (out === undefined) throw new HttpError(503, `${path} is not built: ${client.errors().join("; ") || "building"}`);
      return send(res, 200, out, TYPES[extname(path)]);
    }
    if (method === "GET" && path === "/favicon.ico") return send(res, 200, FAVICON, "image/svg+xml");
    if (method === "GET" && path === "/studio/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(`data: ${JSON.stringify(state())}\n\n`);
      pages.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping);
        pages.delete(res);
      });
      return;
    }
    if (method === "POST" && path === "/api/studio/model") {
      const { model } = JSON.parse((await body(req)).toString("utf8")) as { model: string };
      writeModel(dir, opts.agent, model);
      noteAgent(dir, opts.agent);
      push();
      return send(res, 200, withModel(agentStatus));
    }
    if (method === "POST" && path === "/api/studio/message") {
      const post = await json<{ text?: unknown }>(req);
      const text = typeof post.text === "string" ? post.text.trim() : "";
      if (text === "") throw new HttpError(400, "say something");
      const existing = threads(readJournal(dir)).get(CHAT_THREAD);
      appendEntry(dir, { type: "message", id: newId("m"), thread: CHAT_THREAD, by: "person", parts: [{ text }], marks: [] });
      const action = existing === undefined ? null : replyAction(existing.state);
      if (existing !== undefined && action !== null) appendEntry(dir, { type: "state", thread: CHAT_THREAD, by: "person", action, to: transition(existing, action, "person") });
      const all = readJournal(dir);
      agent.onEntries(all.slice(-2), all);
      push();
      return send(res, 200, { ok: true });
    }
    if (method === "POST" && path === "/api/studio/run") {
      // The studio agent's commands (codapple studio …), run here so open drawings are closed before they move.
      const post = await json<{ args?: unknown }>(req);
      const args = Array.isArray(post.args) && post.args.every((x) => typeof x === "string") ? (post.args as string[]) : [];
      for (const p of touches(args)) await closePath(p);
      let out: string;
      try {
        out = runStudio(dir, args);
      } catch (error) {
        return send(res, 200, { error: error instanceof Error ? error.message : String(error) });
      }
      log.info("studio.run", { args: args.slice(0, 3) });
      // A drawing given something to do starts its agent now, without waiting for a visit.
      const started = args[0] === "tell" ? args[1] : args[0] === "new" && args.includes("--intention") ? /^made (\S+)/.exec(out)?.[1] : undefined;
      if (started !== undefined) void openPath(started).catch((e: unknown) => log.warn("studio.open-failed", { path: started, message: String(e) }));
      push();
      return send(res, 200, { out });
    }
    const tmpl = /^\/template\/([a-z0-9-]+)$/.exec(path);
    if (method === "GET" && tmpl !== null) return send(res, 200, template(tmpl[1]!), "text/plain; charset=utf-8");
    const thumb = /^\/thumb\/(.+)\.png$/.exec(path);
    if (method === "GET" && thumb !== null) {
      const w = workOf(thumb[1]!.split("/"));
      if (!w || w.rest !== "/") throw new HttpError(404, "no drawing");
      const work = join(dir, w.path);
      const latest = join(work, ".codapple", "render", "latest");
      const file = mediumOf(readInfo(work)) === "svg" ? join(latest, "input-0000.png") : lastSnapshot(latest);
      if (file === null || !existsSync(file)) throw new HttpError(404, "no picture yet");
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      return void res.end(readFileSync(file));
    }
    if (path.startsWith("/d/")) {
      const w = workOf(path.slice(3).split("/").filter((p, i, all) => p !== "" || i < all.length - 1));
      if (w !== null) {
        if (!path.slice(3).startsWith(`${w.path}/`)) {
          res.writeHead(301, { location: `/d/${w.path}/` });
          return void res.end();
        }
        const open = await openPath(w.path);
        // The drawing's routes see paths from its own root.
        req.url = `${path.slice(3 + w.path.length)}${url.search}`;
        return open.routes(req, res);
      }
    }
    throw new HttpError(404, `no route ${method} ${path}`);
  };
  const server = listenWith(handle, () => log);
  const port = await listen(server, opts.port).catch(async error => {
    clearInterval(poll);
    await client.dispose();
    throw error;
  });
  base = `http://localhost:${port}/`;
  // For codapple studio commands (and a sandboxed agent's), which hand their work to this server.
  writeFileSync(join(localDir(dir), "server.json"), JSON.stringify({ url: base, pid: process.pid, agent: opts.agent }));
  log.info("studio.serving", { url: base, studio: dir, agent: opts.agent });
  agent.kick(readJournal(dir));
  return {
    url: base,
    port,
    dir,
    agent,
    close: async () => {
      clearInterval(poll);
      for (const p of pages) p.end();
      await agent.stop();
      for (const path of [...works.keys()]) await closePath(path);
      await client.dispose();
      await closeServer(server);
    },
  };
}

const STUDIO_PAGE = (title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")} · codapple</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/studio.css"></head>
<body><div id="studio"></div><script type="module" src="/studio.js"></script></body></html>`;

function listenWith(handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>, log: () => Logger | null): Server {
  return createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (status >= 500) log()?.error("request.failed", { url: req.url, status, message, stack: error instanceof Error ? error.stack : undefined });
      else log()?.warn("request.refused", { url: req.url, status, message });
      if (!res.headersSent) send(res, status, { error: message });
      else res.end();
    });
  });
}

async function listen(server: Server, port: number): Promise<number> {
  await new Promise<void>((done, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      done();
    });
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : port;
}

async function closeServer(server: Server): Promise<void> {
  // Close the open connections first: a page's event stream stays open, and server.close() waits for them all.
  const closed = new Promise<void>((done) => server.close(() => done()));
  server.closeAllConnections();
  await closed;
}

/** Open a work: its routes answer under `base` (the page's full URL, ending in /). */
async function openWork(opts: ServeOptions & { base: string; studio: string | null }): Promise<OpenWork> {
  const dir = opts.work;
  if (!existsSync(join(dir, MANIFEST)) && mediumOf(readInfo(dir)) === "dapple") {
    throw new HttpError(409, "This work needs migration. Review codapple migrate " + dir + " first.");
  }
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

  // --- the figure ----------------------------------------------------------
  let figure: FigureState = { version: "" };
  const figureDir = localDir(dir, "figures");
  const drafts = localDir(dir, "pastes");
  const pasted = /^paste-[a-f0-9-]{36}\.(png|jpg|webp)$/;
  for (const name of readdirSync(drafts).filter(name => pasted.test(name))) {
    const file = join(drafts, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && Date.now() - stat.mtimeMs > 7 * 86400000) rmSync(file, { force: true });
  }
  const figureCode = (version: string): string | null => {
    const file = join(figureDir, `${version}.js`);
    return /^[0-9a-f]{12}$/.test(version) && existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  // The drawing's medium: a dapple figure is bundled to /figure.js; an SVG is checked and served as /drawing.svg.
  const medium = mediumOf(readInfo(dir));
  const figureSvg = (version: string): string | null => {
    const file = join(figureDir, `${version}.svg`);
    return /^[0-9a-f]{12}$/.test(version) && existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  /** Build a drawing file: a bundle, or a checked SVG, kept under its content hash. */
  const buildDrawing = async (file: string): Promise<({ ok: true } & FigureState) | { ok: false; error: string }> => {
    if (medium === "svg") {
      if (!existsSync(file)) return { ok: false, error: `no drawing at ${file}` };
      const text = readFileSync(file, "utf8");
      const problem = svgProblem(text);
      if (problem !== null) return { ok: false, error: problem };
      const version = createHash("sha256").update(text).digest("hex").slice(0, 12);
      writeFileSync(join(figureDir, `${version}.svg`), text);
      return { ok: true, version };
    }
    const result = await buildFigure(file);
    if (!result.ok) return result;
    try {
      const { readManifest } = await headless();
      const manifest = readManifest(dirname(file));
      // The version is of what the figure is and how it mounts: its code, and the manifest fields a mount reads
      // (the declaration and size mirrored from the code, presentation, renderers). The rest of the manifest
      // (presets, preview, title, description, credits, hosts) reaches the page without a new version, so
      // the figure on show keeps running: a preset added or edited appears in the menu and nothing restarts.
      const { inputVersion, accepts, size, images, sound, summary, presentation, renderers } = manifest;
      const version = createHash("sha256").update(result.code).update(JSON.stringify({ inputVersion, accepts, size, images, sound, summary, presentation, renderers })).digest("hex").slice(0, 12);
      // Each preset by what it is now, its recipe and its inputs file: the page stops saying the figure is at one that changed.
      const presets = Object.fromEntries(Object.entries(manifest.moments ?? {}).map(([name, recipe]) => {
        const hash = createHash("sha256").update(JSON.stringify(recipe));
        if (recipe.inputs) hash.update(readFileSync(join(dirname(file), recipe.inputs)));
        return [name, hash.digest("hex").slice(0, 12)];
      }));
      writeFileSync(join(figureDir, `${version}.js`), result.code);
      return { ok: true, version, manifest, presets };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  };
  // Watch notifications can be lost. Capture the file identities *before* building
  // so an edit racing the bundle stays visible to the next poll.
  const affectsDrawing = (name: string): boolean => medium === "svg"
    ? name === drawingFile("svg") || name === SVG_INFO
    : name === FIGURE_FILE || name.endsWith(".ts") || /\.(json|png|jpe?g|webp)$/i.test(name);
  const sourceStamp = (): string => (medium === "svg" ? "" : resolverStamp()) + JSON.stringify(readdirSync(dir).filter(affectsDrawing).sort().map(name => {
    const stat = statSync(join(dir, name), { throwIfNoEntry: false });
    return [name, stat?.ino, stat?.size, stat?.mtimeMs, stat?.ctimeMs];
  }));
  let builtFrom = "";
  let buildingFrom = "";
  let building: Promise<void> | null = null;
  let again = false;
  const rebuildFigure = async (): Promise<void> => {
    if (building !== null) {
      again = true;
      return building;
    }
    building = (async () => {
      do {
        again = false;
        const started = Date.now();
        let stamp = "";
        try { stamp = sourceStamp(); } catch (error) { log.warn("figure.stat-failed", { error: String(error) }); }
        buildingFrom = stamp;
        const result = await buildDrawing(join(dir, drawingFile(medium)));
        builtFrom = stamp;
        if (result.ok) {
          const version = result.version;
          figure = { version, ...(result.manifest && { manifest: result.manifest }), ...(result.presets && { presets: result.presets }) };
          log.info("figure.built", { version, ms: Date.now() - started });
        } else {
          // The last good drawing stays up; the error is shown beside it.
          figure = { ...figure, error: result.error };
          log.warn("figure.build-failed", { version: figure.version, error: result.error });
        }
        broadcast({ type: "figure", figure });
      } while (again);
    })().finally(() => {
      building = null;
    });
    return building;
  };
  await rebuildFigure();

  // The drawing as of a commit, for history: the commit's code written out and
  // bundled like the live figure, kept by content hash with it. A commit never
  // changes, so each is built once.
  const figuresAt = new Map<string, Promise<FigureState | null>>();
  const figureAt = (sha: string): Promise<FigureState | null> => {
    let p = figuresAt.get(sha);
    if (p === undefined) {
      p = (async () => {
        const into = localDir(dir, join("at", sha));
        const files = codeAt(dir, sha, into);
        if (!files.includes(drawingFile(medium))) return null;
        const started = Date.now();
        const result = await buildDrawing(join(into, drawingFile(medium)));
        rmSync(into, { recursive: true, force: true });
        if (!result.ok) {
          log.warn("figure.at-failed", { sha, error: result.error });
          return { version: "", error: result.error };
        }
        const version = result.version;
        log.info("figure.at", { sha: sha.slice(0, 7), version, ms: Date.now() - started });
        return { version, ...(result.manifest && { manifest: result.manifest }) };
      })();
      figuresAt.set(sha, p);
    }
    return p;
  };

  // --- the agent -----------------------------------------------------------
  // The model is chosen per drawing (kept in its .codapple/); the page's menu lists the engine's.
  const withModel = (s: { running: boolean; detail?: string; networkSince?: number }): AgentStatus => ({ adapter: opts.agent, ...s, model: readModel(dir, opts.agent), models: agentModels(opts.agent) });
  let agentStatus: AgentStatus = withModel({ running: false });
  noteAgent(dir, opts.agent);
  const agent = makeAgent(opts.agent, {
    dir,
    log,
    status: (s) => {
      agentStatus = withModel(s);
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
    if (entries.some(e => e.type === "message" && e.by === "agent")) {
      safely("figure.reply", () => checkDrawing("reply"));
    }
    broadcast({ type: "entries", from: journalCount, entries });
    journalCount += entries.length;
    agent.onEntries(entries, readJournal(dir));
    const head = headCommit(dir);
    if (head !== lastHead) {
      lastHead = head;
      broadcast({ type: "history", history: history(dir) });
    }
  };
  // The work's info (its size, after a resize; its title): the page's sheet follows it.
  let lastInfo = JSON.stringify(readInfo(dir));
  const pushInfo = (): void => {
    const info = readInfo(dir);
    if (JSON.stringify(info) === lastInfo) return;
    lastInfo = JSON.stringify(info);
    broadcast({ type: "info", info });
  };
  let figureTimer: ReturnType<typeof setTimeout> | undefined;
  const watchers: FSWatcher[] = [
    watch(dir, (_event, name) => {
      if (name === JOURNAL_FILE) safely("watch", readNewEntries);
      else if (name !== null && affectsDrawing(name)) {
        if (name === MANIFEST || name === SVG_INFO) safely("watch", pushInfo);
        clearTimeout(figureTimer);
        figureTimer = setTimeout(() => {
          figureTimer = undefined;
          void rebuildFigure();
        }, 60);
      }
    }),
  ];
  const checkDrawing = (reason: "poll" | "hello" | "reply"): void => {
    const changed = sourceStamp() !== (building ? buildingFrom : builtFrom);
    if (changed || reason !== "poll") {
      log.info("figure.check", { reason, changed, version: figure.version, building: !!building, clients: clients.size });
    }
    if (!changed) return;
    clearTimeout(figureTimer);
    figureTimer = undefined;
    safely("figure.info", pushInfo);
    void rebuildFigure();
  };
  const poll = setInterval(() => {
    safely("poll", readNewEntries);
    if (clients.size) safely("figure.poll", () => checkDrawing("poll"));
  }, 1500);

  // --- requests --------------------------------------------------------------
  const workId = createHash("sha256").update(dir).digest("hex").slice(0, 12);
  const snapshot = (): WorkSnapshot => ({ id: workId, info: readInfo(dir), entries: readJournal(dir), history: history(dir), figure, agent: agentStatus, studio: opts.studio });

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
    if (method === "POST" && (path === "/api/preset" || path === "/api/preset/delete")) {
      const preset = await json<SavePreset | DeletePreset>(req);
      if (!figure.manifest || figure.error || preset.version !== figure.version) throw new HttpError(409, "The figure changed. Try again.");
      try {
        if (path === "/api/preset") await savePreset(dir, preset as SavePreset);
        else await deletePreset(dir, preset.name);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }
      await rebuildFigure();
      // The answer names the build that has the change: none, when the figure no longer builds.
      const name = String(preset.name).trim();
      if (figure.error !== undefined || (path === "/api/preset" && !Object.hasOwn(figure.manifest?.moments ?? {}, name))) throw new HttpError(409, "Saved, but the figure does not build with it: " + (figure.error ?? "the preset is not in the new build"));
      return send(res, 200, { name, version: figure.version });
    }
    if (method === "GET" && path === "/api/inputs") {
      // An inputs file beside the figure, by name, for a state link that replays it: as it is in the folder now.
      try {
        return send(res, 200, siblingInputs(dir, url.searchParams.get("file") ?? ""));
      } catch (error) {
        throw new HttpError(404, error instanceof Error ? error.message : String(error));
      }
    }
    if (method === "GET" && path === "/api/preset/inputs") {
      // The inputs file of a preset, for the page to mount the figure live at it.
      const name = url.searchParams.get("name") ?? "";
      if (url.searchParams.get("v") !== figure.version || !Object.hasOwn(figure.manifest?.moments ?? {}, name)) throw new HttpError(404, "No such preset in the current figure");
      return send(res, 200, await presetInputs(dir, name));
    }
    if (method === "GET" && path === "/figure.js") {
      const code = figureCode(url.searchParams.get("v") ?? figure.version);
      if (code === null) throw new HttpError(404, `no figure build ${url.searchParams.get("v") ?? ""}`);
      return send(res, 200, code, "text/javascript");
    }
    if (method === "GET" && path === "/drawing.svg") {
      const text = figureSvg(url.searchParams.get("v") ?? figure.version);
      if (text === null) throw new HttpError(404, `no drawing ${url.searchParams.get("v") ?? ""}`);
      // The page shows it as an image, where nothing runs; opened on its own, nothing runs either.
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store", "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; sandbox" });
      res.end(text);
      return;
    }
    if (method === "GET" && path === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      safely("figure.hello", () => checkDrawing("hello"));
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
      return send(res, 200, { entries: journalAt(dir, sha), figure: await figureAt(sha) });
    }
    if (method === "POST" && path.startsWith("/api/paste/")) {
      const name = path.slice("/api/paste/".length);
      if (!pasted.test(name)) throw new HttpError(400, "invalid image name");
      const bytes = await body(req, 16 * 1024 * 1024);
      const valid = name.endsWith(".png") ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        : name.endsWith(".jpg") ? bytes.subarray(0, 3).toString("hex") === "ffd8ff"
        : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
      if (!valid) throw new HttpError(400, "invalid image format");
      writeFileSync(join(drafts, name), bytes, { flag: "wx" });
      return send(res, 200, {});
    }
    if (method === "GET" && path.startsWith("/assets/")) {
      const name = path.slice("/assets/".length);
      if (pasted.test(name) && lstatSync(join(drafts, name), { throwIfNoEntry: false })?.isFile()) {
        return send(res, 200, readFileSync(join(drafts, name)), TYPES[extname(name)]);
      }
      const file = normalize(join(dir, decodeURIComponent(path)));
      if (!file.startsWith(join(dir, "assets") + sep) || !existsSync(file)) throw new HttpError(404, "no such asset");
      const type = TYPES[extname(file)] ?? "application/octet-stream";
      if (type.startsWith("audio/")) {
        if (!realpathSync(file).startsWith(join(realpathSync(dir), "assets") + sep)) throw new HttpError(404, "no such asset");
        return sendAudio(req, res, file, type);
      }
      return send(res, 200, readFileSync(file), type);
    }
    if (method === "POST" && path === "/api/message") {
      const post = await json<PostMessage>(req);
      // The figure's state is checked before anything is written: a bad one is refused, not kept in the journal.
      let figureAt: MessageEntry["figure"];
      try {
        figureAt = post.figure === undefined || medium !== "dapple" ? undefined : keepFigureState(dir, post.figure);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }
      const marks = checkedMarks(post.marks);
      for (const { shape } of marks) {
        if (shape.kind !== "image") continue;
        const name = shape.src.slice("assets/".length);
        if (shape.src !== "assets/" + name || !pasted.test(name)) throw new HttpError(400, "invalid image reference");
        const assets = join(dir, "assets");
        mkdirSync(assets, { recursive: true });
        if (!lstatSync(assets).isDirectory()) throw new HttpError(400, "invalid assets directory");
        const target = join(assets, name);
        if (lstatSync(target, { throwIfNoEntry: false })?.isFile()) continue; // retry
        const draft = join(drafts, name);
        if (!lstatSync(draft, { throwIfNoEntry: false })?.isFile()) throw new HttpError(400, "missing image, please paste again");
        renameSync(draft, target);
      }
      const existing = post.thread === undefined ? undefined : threads(readJournal(dir)).get(post.thread);
      const thread = existing?.id ?? (post.thread === CHAT_THREAD ? CHAT_THREAD : newId("t"));
      const entry = appendEntry(dir, {
        type: "message",
        id: newId("m"),
        thread,
        by: "person",
        parts: post.parts,
        marks,
        ...(post.speech === undefined ? {} : { speech: post.speech }),
        ...(figureAt === undefined ? {} : { figure: figureAt }),
        ...(post.view === undefined ? {} : { view: post.view }),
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
      if (args[0] !== "render" && args[0] !== "done" && args[0] !== "resize") throw new HttpError(400, "only render, done and resize run here");
      const cwd = typeof req2.cwd === "string" && (req2.cwd === dir || req2.cwd.startsWith(`${dir}/`)) ? req2.cwd : dir;
      log.info("agent.cli", { args: args.slice(0, 2) });
      return send(res, 200, await codapple(cwd, args));
    }
    if (method === "POST" && path === "/api/agent/model") {
      const { model } = JSON.parse((await body(req)).toString("utf8")) as { model: string };
      writeModel(dir, opts.agent, model);
      noteAgent(dir, opts.agent);
      agentStatus = withModel({ running: agentStatus.running, ...(agentStatus.networkSince === undefined ? {} : { networkSince: agentStatus.networkSince }), ...(agentStatus.detail === undefined ? {} : { detail: agentStatus.detail }) });
      broadcast({ type: "agent", agent: agentStatus });
      return send(res, 200, agentStatus);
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

  const url = opts.base;
  // Where this work is served: for codapple commands run by a sandboxed agent, which hand some work back to the server.
  writeFileSync(join(localDir(dir), "server.json"), JSON.stringify({ url, pid: process.pid, agent: opts.agent }));
  log.info("serving", { url, work: dir, agent: opts.agent, dev: opts.dev });
  agent.kick(readJournal(dir));

  return {
    routes,
    log,
    agent,
    askPage,
    close: async () => {
      clearInterval(poll);
      clearTimeout(figureTimer);
      for (const w of watchers) w.close();
      for (const c of clients) c.end();
      await agent.stop();
      await client.dispose();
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
    case "agent":
      return { type: e.type, engine: e.engine, model: e.model };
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
      studio: { type: "boolean" },
    },
  });
  const target = resolve(positionals[0] ?? ".");
  if (v.init !== undefined && !isWork(target)) {
    const kind = kindOf(v.init);
    initWork(target, { kind: kind.id, title: "Untitled", intention: "", width: kind.size[0], height: kind.size[1] });
  }
  const agentName = (v.agent ?? "external") as AgentName;
  if (existsSync(join(target, STUDIO_FILE)) || v.studio === true) {
    if (!existsSync(join(target, STUDIO_FILE))) initStudio(target, "Drawings");
    const studio = await serveStudio({ studio: target, port: Number(v.port ?? 5310), agent: agentName, dev: v.dev === true });
    console.log(`codapple: ${studio.url}  (studio ${target}, agent ${agentName})`);
    const stop = (): void => {
      setTimeout(() => process.exit(0), 3000).unref();
      void studio.close().then(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }
  const work = findWork(target);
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
