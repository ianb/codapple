// codapple dev <tool>: what an agent developing codapple uses to see the page
// without a person's browser. Each prints what it found and where it put it.
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ClientLogRecord } from "../shared/protocol.js";
import type { Model, Msg } from "../client/app/model.js";
import { initModel } from "../client/app/model.js";
import { update } from "../client/app/update.js";
import { LOCAL_DIR, isWork, findWork, initWork } from "../node/work.js";
import { kindOf } from "../shared/kinds.js";
import { UsageError } from "./main.js";

export const DEV_USAGE = `usage: codapple dev <tool> [options]

  serve [work] [--agent a] [--port n]   the page with live reload; default work: works/dev (works/figure-dev if the original needs migration)
  shot [url] [--out png] [--script steps.json] [--size WxH] [--audio wav]
                                        a headless screenshot of the page (default: the running server's)
                                        --script runs steps first (src/dev/drive.ts: drag, click, select, type, dispatch, waitFor, shot)
  state [--work dir]                    the open page's Model, as JSON
  page-log [--work dir]                 the open page's last 500 log records
  logs [stream] [--work dir] [-n N]     the last N lines of .codapple/logs/<stream>.jsonl (server, client, agent)
  replay [--work dir] [--session s] [--upto seq] [--out png]
                                        fold a page session's logged msgs through update, in Node; prints the Model,
                                        or with --out shows it in a headless page and screenshots it
  sessions [--work dir]                 page sessions in client.jsonl, with their sizes
  demo <dir> [--intention text]         a work with sample paint and a first request (an archipelago)
  record <storyboard.json> --out <dir> [--agent codex] [--size WxH]
                                        act a storyboard (src/dev/record.ts) as the person on a new work in <dir>/work,
                                        with a real agent, keeping every frame the page paints in <dir>/frames
  site-title                            build site/title.js and site/title.png from src/site/title (the page's title)
  film <dir> [--width 1280]             cut a recording into film.mp4 and poster.jpg: the person's parts
                                        at their own pace, each wait for the agent in a few seconds`;

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
// Leave the developer's pre-migration work alone while keeping pnpm dev usable.
const defaultWork = join(ROOT, "works/dev");
const DEV_WORK = existsSync(join(defaultWork, "sketch-tea.ts")) && !existsSync(join(defaultWork, "dapple.json")) ? join(ROOT, "works/figure-dev") : defaultWork;

function work(dir: string | undefined): string {
  return findWork(dir ?? (isWork(process.cwd()) ? process.cwd() : DEV_WORK));
}

function serverUrl(dir: string): string {
  const file = join(dir, LOCAL_DIR, "server.json");
  if (!existsSync(file)) throw new UsageError(`no server has run for ${dir} (codapple dev serve)`);
  return (JSON.parse(readFileSync(file, "utf8")) as { url: string }).url;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url).catch(() => {
    throw new UsageError(`the server at ${url} is not answering`);
  });
  const data: unknown = await res.json();
  if (!res.ok) throw new UsageError(`${url}: ${JSON.stringify(data)}`);
  return data;
}

function clientRecords(dir: string): ClientLogRecord[] {
  const file = join(dir, LOCAL_DIR, "logs", "client.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as ClientLogRecord);
}

/** Fold a session's log: its init model, then its msgs, through update (effects are not run). */
export function replay(records: readonly ClientLogRecord[], session: string, upto = Infinity): { model: Model; msgs: number } {
  const own = records.filter((r) => r.session === session && r.seq <= upto).sort((a, b) => a.seq - b.seq);
  // Fold from the last init at or before upto (a replace writes a new one).
  const at = own.findLastIndex((r) => r.kind === "init");
  if (at < 0) throw new Error(`session ${session} has no init record${upto === Infinity ? "" : ` at or before ${upto}`}: the log was cut (rolled over?) or this is not a session id`);
  let model: Model = own[at]!.data as Model;
  let msgs = 0;
  let last = own[at]!.seq;
  for (const r of own.slice(at + 1)) {
    if (r.seq !== last && r.seq !== last + 1) throw new Error(`session ${session}: the log skips from seq ${last} to ${r.seq} (records were lost), so a replay would be wrong`);
    last = r.seq;
    if (r.kind !== "msg") continue;
    model = update(model, r.data as Msg)[0];
    msgs++;
  }
  return { model, msgs };
}

export async function dev(argv: string[]): Promise<void> {
  const [tool, ...rest] = argv;
  const { values: v, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      work: { type: "string" },
      out: { type: "string" },
      script: { type: "string" },
      size: { type: "string" },
      width: { type: "string" },
      audio: { type: "string" },
      agent: { type: "string" },
      port: { type: "string" },
      session: { type: "string" },
      upto: { type: "string" },
      n: { type: "string", short: "n" },
      intention: { type: "string" },
    },
  });
  switch (tool) {
    case undefined:
    case "help":
      console.log(DEV_USAGE);
      return;
    case "demo": {
      const { makeDemo } = await import("../dev/demo.js");
      const target = positionals[0];
      if (target === undefined) throw new UsageError("expected a folder for the demo work");
      const intention = v.intention ?? "A storybook map of a windy archipelago: fishing villages, sea cliffs, old ruins inland.";
      console.log(`demo work made: ${makeDemo(resolve(target), intention)}`);
      return;
    }
    case "serve": {
      const target = resolve(positionals[0] ?? DEV_WORK);
      if (!isWork(target)) {
        const kind = kindOf("map");
        initWork(target, { kind: kind.id, title: "Dev map", intention: "", width: kind.size[0], height: kind.size[1] });
      }
      const { serveCommand } = await import("../server/main.js");
      return serveCommand([target, "--dev", "--agent", v.agent ?? "external", ...(v.port === undefined ? [] : ["--port", v.port])]);
    }
    case "record": {
      const { open, settled } = await import("../dev/browser.js");
      const { record } = await import("../dev/record.js");
      const { serve } = await import("../server/main.js");
      const script = positionals[0];
      if (script === undefined || v.out === undefined) throw new UsageError("expected a storyboard and --out <dir>");
      const board = JSON.parse(readFileSync(script, "utf8")) as import("../dev/record.js").Storyboard;
      const out = resolve(v.out);
      const [w, h] = (v.size ?? "1280x800").split("x").map(Number);
      const workDir = initWork(join(out, "work"), { kind: board.kind, title: board.title, intention: "", width: board.width, height: board.height });
      const server = await serve({ work: workDir, port: 0, agent: (v.agent ?? "codex") as import("../server/agents.js").AgentName, dev: false, quiet: true, ...(v.agent === "mock" ? { mock: { delayMs: 6000 } } : {}) });
      const opened = await open(server.url, { width: w ?? 1280, height: h ?? 800 });
      try {
        await settled(opened.page);
        const timeline = await record(opened.page, board, out);
        console.log(`${timeline.frames.length} frames, ${timeline.waits.length} waits: ${out}`);
      } finally {
        await opened.close();
        await server.close();
      }
      return;
    }
    case "site-title": {
      const { buildSiteTitle } = await import("../dev/site-title.js");
      console.log((await buildSiteTitle()).join("\n"));
      return;
    }
    case "film": {
      const { film } = await import("../dev/record.js");
      const target = positionals[0];
      if (target === undefined) throw new UsageError("expected a recording's folder");
      const made = film(resolve(target), { width: Number(v.width ?? 1280), hold: 1.1, wait: 4, end: 3 });
      console.log(`${made.seconds.toFixed(1)} s\n${made.files.join("\n")}`);
      return;
    }
    case "shot": {
      const { open, settled } = await import("../dev/browser.js");
      const { drive } = await import("../dev/drive.js");
      const url = positionals[0] ?? serverUrl(work(v.work));
      const [w, h] = (v.size ?? "1440x900").split("x").map(Number);
      const out = resolve(v.out ?? join(ROOT, "out", "shots", `shot-${Date.now()}.png`));
      mkdirSync(resolve(out, ".."), { recursive: true });
      const opened = await open(url, { width: w ?? 1440, height: h ?? 900, ...(v.audio === undefined ? {} : { audio: resolve(v.audio) }) });
      try {
        await settled(opened.page);
        if (v.script !== undefined) {
          const steps = JSON.parse(readFileSync(v.script, "utf8")) as import("../dev/drive.js").Step[];
          await drive(opened.page, steps, async (name) => {
            const p = out.replace(/\.png$/, `-${name}.png`);
            await opened.page.screenshot({ path: p });
            console.log(p);
          });
          await settled(opened.page);
        }
        await opened.page.screenshot({ path: out });
        console.log(out);
      } finally {
        // dapple's canvas-format note is expected in headless Chrome; anything else is worth reading.
        const problems = opened.console.filter((l) => /^\[(error|pageerror|warning)\]/.test(l) && !l.includes("configured with a different format"));
        if (problems.length > 0) console.log(`console:\n${problems.join("\n")}`);
        await opened.close();
      }
      return;
    }
    case "state":
      console.log(JSON.stringify(await getJson(`${serverUrl(work(v.work))}api/dev/page?what=state`), null, 2));
      return;
    case "page-log":
      for (const r of (await getJson(`${serverUrl(work(v.work))}api/dev/page?what=log`)) as ClientLogRecord[]) console.log(JSON.stringify(r));
      return;
    case "logs": {
      const dir = join(work(v.work), LOCAL_DIR, "logs");
      const stream = positionals[0] ?? "server";
      const file = join(dir, `${stream}.jsonl`);
      if (!existsSync(file)) throw new UsageError(`no ${stream} log (have: ${existsSync(dir) ? readdirSync(dir).join(", ") : "none"})`);
      const lines = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
      for (const l of lines.slice(-Number(v.n ?? 40))) console.log(l);
      return;
    }
    case "sessions": {
      const counts = new Map<string, { n: number; first: string; last: string }>();
      for (const r of clientRecords(work(v.work))) {
        const c = counts.get(r.session) ?? { n: 0, first: r.at, last: r.at };
        counts.set(r.session, { n: c.n + 1, first: c.first, last: r.at });
      }
      for (const [s, c] of counts) console.log(`${s}  ${c.n} records  ${c.first} .. ${c.last}`);
      return;
    }
    case "replay": {
      const records = clientRecords(work(v.work));
      const session = v.session ?? records.at(-1)?.session;
      if (session === undefined) throw new UsageError("no page sessions logged yet");
      const { model, msgs } = replay(records, session, v.upto === undefined ? Infinity : Number(v.upto));
      console.error(`session ${session}: ${msgs} msgs folded`);
      if (v.out === undefined) {
        console.log(JSON.stringify(model, null, 2));
        return;
      }
      // Show the replayed model in a page and screenshot it.
      const { open, settled } = await import("../dev/browser.js");
      const opened = await open(serverUrl(work(v.work)));
      try {
        await settled(opened.page);
        await opened.page.evaluate((m) => (window as unknown as { codapple: { replace: (m: unknown) => void } }).codapple.replace(m), { ...model, connection: "live" } as unknown);
        await settled(opened.page);
        const out = resolve(v.out);
        await opened.page.screenshot({ path: out });
        console.log(out);
      } finally {
        await opened.close();
      }
      return;
    }
    default:
      throw new UsageError(`unknown dev tool "${tool}"\n\n${DEV_USAGE}`);
  }
}
