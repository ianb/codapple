// The page's entry: start the TEA app, connect it to the server's events, and
// run its effects. State the person would lose on a reload (tools, view,
// unsaved paint, a half-written message) is kept in sessionStorage, so a
// reload after a code change puts them back where they were.
import { uploaded } from "./paste.js";
import { figureNow, getLive, presetOf } from "./app/live.js";
import type { PostMessage } from "../shared/protocol.js";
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
import { at, setTabTitle } from "./base.js";

const KEEP = "codapple:model";
/**
 * A new session id for every page load: each load's log is its own run, from
 * its init (the restored model) on, so a replay never mixes two loads, and a
 * duplicated tab does not share ids.
 */
function sessionId(): string {
  return Math.random().toString(36).slice(2, 8);
}

function restored(model: Model): Model {
  const saved = sessionStorage.getItem(KEEP);
  if (saved === null) return model;
  try {
    const kept = JSON.parse(saved) as Partial<Model>;
    // Fields added since the state was saved take their defaults.
    // The Use tool became the hand (Pan).
    const tool = (kept.tool as { mode: string } | undefined)?.mode === "use" ? { mode: "pan" as const } : kept.tool;
    return { ...model, ...kept, ...(tool === undefined ? {} : { tool }), composer: { ...EMPTY_COMPOSER, ...kept.composer } };
  } catch {
    return model;
  }
}

// Kept fields are written only when one of them changed: a pointer move changes none.
let kept: Model | null = null;
function keep(m: Model): void {
  const fields = Object.keys(persisted(m)) as (keyof Model)[];
  if (kept !== null && fields.every((f) => m[f] === kept![f])) return;
  kept = m;
  sessionStorage.setItem(KEEP, JSON.stringify(persisted(m)));
}

let voice: Voice | null = null;
// http effects run one at a time, in order: a paint save lands before the message that follows it.
let httpQueue: Promise<void> = Promise.resolve();

/**
 * A message as it is posted: with the live figure's state (the figure is outside the model, as the clock is), when
 * the drawing is on show. A mark keeps its own params only where they differ from the message's.
 */
function withFigure(post: PostMessage, m: Model): PostMessage {
  const figure = m.layersShown.render && m.past === null ? figureNow() : null;
  if (figure === null) return post;
  const same = (a: object, b: object): boolean => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  const marks = post.marks.map((k) => {
    if (k.params === undefined || !same(k.params, figure.params)) return k;
    const { params: _params, ...rest } = k;
    return rest;
  });
  return { ...post, marks, figure };
}

function run(e: Effect, dispatch: Dispatch<Msg>, model: () => Model, flushView: () => void): void {
  switch (e.type) {
    case "http": {
      // A message goes with the state of the figure it was sent on, read now (not when the queue reaches it).
      const body = e.path === "/api/message" ? withFigure(e.body as PostMessage, model()) : e.body;
      httpQueue = httpQueue.then(async () => {
        try {
          if (e.path === "/api/message") await uploaded((body as PostMessage).marks);
          const res = await fetch(at(e.path), { method: e.method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
          dispatch({ type: "reply", id: e.id, ok: res.ok, data: await res.json() });
        } catch (error) {
          dispatch({ type: "reply", id: e.id, ok: false, data: { error: String(error) } });
        }
      });
      return;
    }
    case "upload":
      httpQueue = httpQueue.then(async () => {
        try {
          await voice?.whenStopped();
          const blob = voice?.take();
          if (blob === null || blob === undefined) throw new Error("no recording");
          const res = await fetch(at(e.path), { method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob });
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
      void fetch(at("/api/dev/answer"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: e.id, data }) });
      return;
    }
    case "focusComposer": {
      // A late transcription or failed request must not interrupt another field.
      if (document.activeElement?.matches("input, textarea, select, [contenteditable]:not(.seg-text)")) return;
      // Inserting a mark replaces the text spans. Restore the caret before typing can resume.
      flushView();
      // At the model's caret, or the end of the last text.
      const caret = model().composer.caret;
      const segs = document.querySelectorAll<HTMLElement>("[data-segment]");
      const target = (caret === null ? undefined : document.querySelector<HTMLElement>(`[data-segment="${caret.index}"]`)) ?? segs[segs.length - 1];
      if (target === undefined) return;
      target.focus();
      const range = document.createRange();
      const node = target.firstChild;
      if (caret !== null && node !== null && node.nodeType === Node.TEXT_NODE && Number(target.dataset["segment"]) === caret.index) {
        range.setStart(node, Math.min(caret.offset, node.textContent?.length ?? 0));
        range.collapse(true);
      } else {
        range.selectNodeContents(target);
        range.collapse(false);
      }
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      return;
    }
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
  after: (m) => {
    if (m.work) setTabTitle(m.work.info.title, m.connection === "live" && m.work.agent.running, m.connection === "live" ? m.work.agent.networkSince : undefined);
    keep(m);
  },
});

// For tests and development tools: the live figure, as the time bar and a message see it.
(window as unknown as { codapple: Record<string, unknown> }).codapple["figure"] = () => {
  const live = getLive();
  return live === null || live.handle.seed === undefined ? null : { tick: live.handle.tick, furthest: live.handle.furthestTick, paused: live.handle.paused, seed: live.handle.seed, params: { ...live.handle.params }, preset: presetOf(live), version: live.version };
};

// Keys go to the app from anywhere on the page (focus can fall to the body: after an undo
// rebuilds the text box, say). Text fields handle their own keys, ⌘Z included.
document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  if (e.defaultPrevented || target.closest(".figure-controls, .figure-host")) return;
  if (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA") return;
  // Enter sends the message; on a focused button it must not also press it.
  if (e.key === "Enter" && target.tagName === "BUTTON") e.preventDefault();
  // ⌘Z is the message's undo, never the browser's.
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") e.preventDefault();
  app.dispatch({ type: "key", key: e.key, meta: e.metaKey || e.ctrlKey, shift: e.shiftKey, t: performance.now() });
});

function connect(): void {
  const source = new EventSource(at("/events"));
  source.onmessage = (e) => app.dispatch({ type: "server", event: JSON.parse(String(e.data)) as ServerEvent });
  source.onerror = () => app.dispatch({ type: "connection", state: "lost" });
}
connect();
