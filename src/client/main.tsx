// The page's entry: start the TEA app, connect it to the server's events, and
// run its effects. State the person would lose on a reload (tools, view,
// unsaved paint, a half-written message) is kept in sessionStorage, so a
// reload after a code change puts them back where they were.
import "@ianb/dapple/browser/figure.css";
import "./style.css";
import type { ServerEvent } from "../shared/protocol.js";
import type { Effect, Model, Msg } from "./app/model.js";
import { EMPTY_COMPOSER, initModel, persisted } from "./app/model.js";
import { update } from "./app/update.js";
import { view } from "./app/view.js";
import { startApp } from "./tea.js";
import type { Dispatch } from "./tea.js";
import { makeVoice } from "./voice.js";
import type { Voice } from "./voice.js";

const KEEP = "codapple:model";
const SESSION = "codapple:session";

function sessionId(): string {
  let id = sessionStorage.getItem(SESSION);
  if (id === null) {
    id = Math.random().toString(36).slice(2, 8);
    sessionStorage.setItem(SESSION, id);
  }
  return id;
}

function restored(model: Model): Model {
  const saved = sessionStorage.getItem(KEEP);
  if (saved === null) return model;
  try {
    const kept = JSON.parse(saved) as Partial<Model>;
    // Fields added since the state was saved take their defaults.
    return { ...model, ...kept, composer: { ...EMPTY_COMPOSER, ...kept.composer } };
  } catch {
    return model;
  }
}

let voice: Voice | null = null;
// http effects run one at a time, in order: a paint save lands before the message that follows it.
let httpQueue: Promise<void> = Promise.resolve();

function run(e: Effect, dispatch: Dispatch<Msg>, model: () => Model): void {
  switch (e.type) {
    case "http":
      httpQueue = httpQueue.then(async () => {
        try {
          const res = await fetch(e.path, { method: e.method, headers: { "content-type": "application/json" }, ...(e.body === undefined ? {} : { body: JSON.stringify(e.body) }) });
          dispatch({ type: "reply", id: e.id, ok: res.ok, data: await res.json() });
        } catch (error) {
          dispatch({ type: "reply", id: e.id, ok: false, data: { error: String(error) } });
        }
      });
      return;
    case "upload":
      httpQueue = httpQueue.then(async () => {
        try {
          await voice?.whenStopped();
          const blob = voice?.take();
          if (blob === null || blob === undefined) throw new Error("no recording");
          const res = await fetch(e.path, { method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob });
          dispatch({ type: "reply", id: e.id, ok: res.ok, data: await res.json() });
        } catch (error) {
          dispatch({ type: "reply", id: e.id, ok: false, data: { error: String(error) } });
        }
      });
      return;
    case "voice":
      voice ??= makeVoice(dispatch);
      voice[e.action]();
      return;
    case "reload":
      sessionStorage.setItem(KEEP, JSON.stringify(persisted(model())));
      location.reload();
      return;
    case "devAnswer": {
      const app = (window as unknown as { codapple: { log: () => unknown[] } }).codapple;
      const data = e.what === "state" ? model() : app.log().slice(-500);
      void fetch("/api/dev/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: e.id, data }) });
      return;
    }
    case "focusComposer":
      requestAnimationFrame(() => {
        const segs = document.querySelectorAll<HTMLElement>("[data-segment]");
        const last = segs[segs.length - 1];
        if (last === undefined) return;
        last.focus();
        // Caret at the end.
        const range = document.createRange();
        range.selectNodeContents(last);
        range.collapse(false);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      });
      return;
    case "later":
      setTimeout(() => dispatch(e.msg), e.ms);
      return;
  }
}

const session = sessionId();
const app = startApp<Model, Msg, Effect>({
  root: document.getElementById("app")!,
  session,
  model: restored(initModel({ session })),
  update,
  view,
  run,
  after: (m) => sessionStorage.setItem(KEEP, JSON.stringify(persisted(m))),
});

function connect(): void {
  const source = new EventSource("/events");
  source.onmessage = (e) => app.dispatch({ type: "server", event: JSON.parse(String(e.data)) as ServerEvent });
  source.onerror = () => app.dispatch({ type: "connection", state: "lost" });
}
connect();
