// A small TEA runtime for the page: one Model, `update` folds each Msg into
// it, `view` draws it with preact, and effects run outside. Every msg and
// effect is numbered and logged; the log goes up to the server
// (client.jsonl), and `window.codapple` exposes the model, the log and
// `dispatch` to development tools, so a session can be inspected, replayed
// and driven from outside.
import { render } from "preact";
import type { ComponentChild } from "preact";
import type { ClientLogRecord } from "../shared/protocol.js";
import { at } from "./base.js";

export type Dispatch<Msg> = (msg: Msg) => void;

export type AppSpec<Model, Msg, Effect> = {
  root: HTMLElement;
  session: string;
  model: Model;
  update: (m: Model, msg: Msg) => [Model, Effect[]];
  view: (m: Model, dispatch: Dispatch<Msg>) => ComponentChild;
  run: (effect: Effect, dispatch: Dispatch<Msg>, model: () => Model, flushView: () => void) => void;
  /** Called after each update with the new model (persistence). */
  after?: (m: Model) => void;
};

export type App<Model, Msg> = {
  dispatch: Dispatch<Msg>;
  model: () => Model;
  log: () => ClientLogRecord[];
  /** Development: show this model instead (a replayed state), logged as a fresh init. */
  replace: (m: Model) => void;
};

const LOG_KEEP = 20000;

export function startApp<Model, Msg, Effect>(spec: AppSpec<Model, Msg, Effect>): App<Model, Msg> {
  let model = spec.model;
  let seq = 0;
  const log: ClientLogRecord[] = [];
  let unsent: ClientLogRecord[] = [];
  let frame = 0;
  let dispatching = false;
  const queue: Msg[] = [];

  const record = (kind: ClientLogRecord["kind"], data: unknown): void => {
    const r: ClientLogRecord = { session: spec.session, seq: seq++, at: new Date().toISOString(), kind, data };
    log.push(r);
    if (log.length > LOG_KEEP) log.splice(0, log.length - LOG_KEEP);
    unsent.push(r);
  };

  const draw = (): void => {
    frame = 0;
    render(spec.view(model, dispatch), spec.root);
  };

  // A DOM effect can require the new elements before the next input event.
  const flushView = (): void => {
    if (frame !== 0) cancelAnimationFrame(frame);
    draw();
  };

  const dispatch = (msg: Msg): void => {
    queue.push(msg);
    // An effect that dispatches synchronously waits its turn: msgs fold strictly in order.
    if (dispatching) return;
    dispatching = true;
    try {
      while (queue.length > 0) {
        const next = queue.shift()!;
        record("msg", next);
        const [m, effects] = spec.update(model, next);
        model = m;
        try {
          spec.after?.(model);
        } catch (error) {
          // Persistence failing (a full sessionStorage) must not drop this msg's effects.
          record("error", { where: "after", message: String(error) });
        }
        for (const e of effects) {
          record("effect", e);
          try {
            spec.run(e, dispatch, () => model, flushView);
          } catch (error) {
            record("error", { effect: e, message: String(error) });
          }
        }
      }
    } finally {
      dispatching = false;
    }
    if (frame === 0) frame = requestAnimationFrame(draw);
  };

  // The log goes up in batches, and whatever is left when the page goes away.
  // A beacon carries at most about 64 KB, so the rest goes in a keepalive fetch, which outlives the page too.
  window.addEventListener("pagehide", () => {
    if (unsent.length === 0) return;
    const body = JSON.stringify(unsent);
    if (body.length > 60000 || !navigator.sendBeacon(at("/api/client-log"), new Blob([body], { type: "application/json" }))) {
      void fetch(at("/api/client-log"), { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true });
    }
    unsent = [];
  });
  setInterval(() => {
    if (unsent.length === 0) return;
    const batch = unsent;
    unsent = [];
    void fetch(at("/api/client-log"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch) }).catch(() => {
      unsent = [...batch, ...unsent];
    });
  }, 1000);

  // Console output and uncaught errors go in the same log.
  for (const level of ["log", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      record(level === "error" ? "error" : "console", { level, text: args.map((a) => (typeof a === "string" ? a : safeJson(a))).join(" ") });
      original(...args);
    };
  }
  window.addEventListener("error", (e) => record("error", { message: e.message, at: `${e.filename}:${e.lineno}` }));
  window.addEventListener("unhandledrejection", (e) => record("error", { message: String(e.reason) }));

  // The starting model, so the log replays: init, then every msg in order.
  record("init", model);
  draw();
  const replace = (m: Model): void => {
    model = m;
    record("init", model);
    draw();
  };
  const app: App<Model, Msg> = { dispatch, model: () => model, log: () => log, replace };
  (window as unknown as { codapple: unknown }).codapple = app;
  return app;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}
