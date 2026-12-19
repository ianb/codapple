// The studio's front page: its drawings (grouped by folder) and starting
// points beside a conversation with the studio agent, which makes, moves and
// removes drawings. Everything shown comes from the server's state stream
// (/studio/events); the only local state is the message being written.
import { render } from "preact";
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./studio.css";
import { networkWait, setTabTitle } from "./base.js";
import { ModelMenu } from "./model-menu.js";
import type { AgentEntry } from "../shared/journal.js";
import { CHAT_THREAD, plainText, threads } from "../shared/journal.js";
import type { StudioState } from "../server/main.js";
import type { StudioWork } from "../node/studio.js";

const SUGGESTIONS = [
  "Start a new map: a river delta with three towns",
  "Put the maps into a maps folder",
  "What does a new picture start from?",
  "Every map should use a parchment border",
];

function ago(at: string | null): string {
  if (at === null) return "";
  const s = (Date.now() - Date.parse(at)) / 1000;
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString("en", { month: "short", day: "numeric" });
}

/** Drawings by folder: the studio's root first, then each group in order. */
function groups(works: readonly StudioWork[]): [string, StudioWork[]][] {
  const by = new Map<string, StudioWork[]>();
  for (const w of works) {
    const folder = w.path.includes("/") ? w.path.slice(0, w.path.lastIndexOf("/")) : "";
    by.set(folder, [...(by.get(folder) ?? []), w]);
  }
  return [...by.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
}

function Card({ w }: { w: StudioWork }): JSX.Element {
  const [thumb, setThumb] = useState(true);
  return (
    <a class="card" href={`/d/${w.path}/`}>
      <div class="thumb" style={{ aspectRatio: `${w.info.width} / ${w.info.height}` }}>
        {thumb && <img src={`/thumb/${w.path}.png?v=${encodeURIComponent(w.changed ?? "")}`} alt="" onError={() => setThumb(false)} />}
      </div>
      <div class="title">{w.info.title}</div>
      <div class="meta">
        <span>{w.path}</span>
        <span>
          {w.info.medium === "svg" && <span class="medium">SVG</span>}
          {ago(w.changed)}
        </span>
      </div>
      {/* Always the same height, so cards line up whether or not an agent is busy. */}
      <div class="status">{w.open > 0 ? <span class="busy">its agent has {w.open === 1 ? "a request" : `${w.open} requests`}</span> : w.waiting > 0 ? <span class="ready">{w.waiting === 1 ? "an answer" : `${w.waiting} answers`} for you</span> : " "}</div>
    </a>
  );
}

/** The agent's words, with drawing paths made into links. */
function Linked({ text, works }: { text: string; works: readonly StudioWork[] }): JSX.Element {
  const paths = works.map((w) => w.path).sort((a, b) => b.length - a.length);
  if (paths.length === 0) return <>{text}</>;
  const re = new RegExp(`(?<![\\w/-])(${paths.map((p) => p.replace(/[-/]/g, "\\$&")).join("|")})(?![\\w-])`, "g");
  const out: (string | JSX.Element)[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push(text.slice(last, m.index));
    out.push(
      <a key={m.index} href={`/d/${m[1]}/`}>
        {m[1]}
      </a>,
    );
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

function Chat({ s }: { s: StudioState }): JSX.Element {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const messages = threads(s.entries).get(CHAT_THREAD)?.messages ?? [];
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages.length]);
  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (text === "") return;
    setError(null);
    const res = await fetch("/api/studio/message", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => null);
    if (res === null || !res.ok) return setError("not sent: the server did not answer");
    setDraft("");
  };
  const busy = s.agent.running && s.agent.networkSince === undefined;
  return (
    <aside class="chat">
      <div class="chat-head">
        <span class={`dot ${busy ? "on" : ""}`} />
        studio agent · {s.agent.adapter}
        <ModelMenu agent={s.agent} choose={(model) => void fetch("/api/studio/model", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) })} />
        {s.agent.networkSince !== undefined ? <strong role="status" class="network-wait">{networkWait(s.agent.networkSince)}</strong> : <span class="doing">{s.agent.detail ?? (busy ? "working" : "")}</span>}
      </div>
      <div class="messages" ref={list}>
        {messages.length === 0 ? (
          <div class="empty">
            <p>The studio agent starts drawings, sorts them into folders, renames and removes them, and keeps the instructions every drawing's agent follows. Each drawing is then drawn by its own agent.</p>
            <div class="suggestions">
              {SUGGESTIONS.map((t) => (
                <button key={t} onClick={() => {
                  setDraft(t);
                  box.current?.focus();
                }}>
                  {t}
                </button>
              ))}
            </div>
          </div>
        ) : (
          [
            ...messages.map((m) => ({
              at: m.at,
              el: (
                <div key={m.id} class={`msg by-${m.by}`}>
                  {m.by === "agent" ? <Linked text={plainText(m)} works={s.works} /> : plainText(m)}
                </div>
              ),
            })),
            // Where the studio agent changed (engine or model), after the talk began: a rule across the chat.
            ...s.entries
              .filter((e): e is AgentEntry => e.type === "agent" && e.at > messages[0]!.at)
              .map((e) => ({ at: e.at, el: <div key={`agent-${e.at}`} class="agent-break"><span>now {e.engine} · {e.label}</span></div> })),
          ]
            .sort((a, b) => a.at.localeCompare(b.at))
            .map((x) => x.el)
        )}
      </div>
      <div class="compose">
        <textarea
          ref={box}
          value={draft}
          placeholder="Ask for a new drawing, or to tidy things up…"
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div class="compose-foot">
          <span class="error">{error ?? ""}</span>
          <button class="send" disabled={draft.trim() === ""} onClick={() => void send()}>
            send
          </button>
        </div>
      </div>
    </aside>
  );
}

function Studio({ s }: { s: StudioState }): JSX.Element {
  return (
    <div class="studio">
      <main>
        <header>{s.title}</header>
        {s.works.length === 0 && <p class="none">No drawings yet: ask the studio agent for one.</p>}
        {groups(s.works).map(([folder, ws]) => (
          <section key={folder}>
            {folder !== "" && <h2>{folder}/</h2>}
            <div class="grid">
              {ws.map((w) => (
                <Card key={w.path} w={w} />
              ))}
            </div>
          </section>
        ))}
        <section class="kinds">
          <h2>Starting points</h2>
          <p class="note">What a new drawing can be: its size, and the paint layers you mark it with. Ask the studio agent what a kind starts from.</p>
          <p class="note">Choose a <b>Dapple figure</b> for a still or interactive drawing made with code. It can display as SVG. Choose <b>standalone SVG</b> to edit one static image file directly.</p>
          <div class="kind-list">
            {s.kinds.map((k) => (
              <div key={k.id} class="kind">
                <div class="kind-title">{k.title}</div>
                <div class="meta">
                  {k.size[0]}×{k.size[1]}
                </div>
                <div class="layers">
                  {k.layers.map((l) => (
                    <span key={l.id} class="layer">
                      <span class="swatch" style={{ background: l.color }} />
                      {l.label}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
      <Chat s={s} />
    </div>
  );
}

function App(): JSX.Element {
  const [s, setS] = useState<StudioState | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    const source = new EventSource("/studio/events");
    let title: string | undefined;
    source.onmessage = (e) => {
      setLost(false);
      const next = JSON.parse(String(e.data)) as StudioState;
      title = next.title;
      setTabTitle(title, next.agent.running, next.agent.networkSince);
      setS(next);
    };
    source.onerror = () => {
      if (title !== undefined) setTabTitle(title, false);
      setLost(true);
    };
    return () => source.close();
  }, []);
  if (s === null) return <div class="loading">connecting…</div>;
  return (
    <>
      {lost && <div class="lost">reconnecting…</div>}
      <Studio s={s} />
    </>
  );
}

render(<App />, document.getElementById("studio")!);
