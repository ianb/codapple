// Structured logs: one JSON object per line, in the work's .codapple/logs/,
// so a later agent can read what happened cold (`codapple dev logs`). Each
// stream is its own file: server.jsonl (this process), client.jsonl (every
// page's messages, effects and console, sent up by the page), agent.jsonl
// (agent adapter runs). A short form of each server line also goes to stderr.
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export type Level = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

const MAX_BYTES = 16 * 1024 * 1024;

export type Logger = {
  debug: (event: string, fields?: LogFields) => void;
  info: (event: string, fields?: LogFields) => void;
  warn: (event: string, fields?: LogFields) => void;
  error: (event: string, fields?: LogFields) => void;
  /** Append raw records to another stream in the same folder (client.jsonl, agent.jsonl). */
  stream: (name: string, records: readonly object[]) => void;
  readonly dir: string;
};

function append(path: string, lines: string): void {
  // One rollover: a log past 16 MB becomes <name>.1, replacing the older one.
  if (existsSync(path) && statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`);
  appendFileSync(path, lines);
}

export function makeLogger(dir: string, opts: { quiet?: boolean } = {}): Logger {
  const serverFile = join(dir, "server.jsonl");
  const write =
    (level: Level) =>
    (event: string, fields: LogFields = {}): void => {
      const record = { at: new Date().toISOString(), level, event, ...fields };
      append(serverFile, `${JSON.stringify(record)}\n`);
      if (opts.quiet !== true && level !== "debug") {
        const detail = Object.entries(fields)
          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
          .join(" ");
        process.stderr.write(`[codapple ${level}] ${event}${detail === "" ? "" : ` ${detail.slice(0, 300)}`}\n`);
      }
    };
  return {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
    stream: (name, records) => {
      if (records.length === 0) return;
      append(join(dir, `${name}.jsonl`), records.map((r) => `${JSON.stringify(r)}\n`).join(""));
    },
    dir,
  };
}
