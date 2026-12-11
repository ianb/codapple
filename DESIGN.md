# Codapple design

Codapple makes a picture through a conversation. The person paints rough
intent on a canvas and talks or types, pointing as they go; an agent (Claude
Code, or any agent that can run a command and read files) draws the picture as
a [dapple](https://github.com/ianb/dapple) sketch, looks at its own renders,
and answers on the same canvas. A fantasy map is the first kind of picture;
the editor is not specific to maps.

## A work is a folder

One picture is a **work**: a folder that is its own git repository. The page's
server and the agent both act on it directly, on the same machine; each side
renders the sketch locally with dapple.

```
my-map/
  work.json          kind, title, intention (what the person set out to make), size
  paint/paint.json   what the person painted: strokes per layer, and labels
  paint-tea.ts       the paint as a sketch module (generated on every save)
  sketch-tea.ts      the agent's drawing: a dapple TEA sketch importing ./paint-tea.js
  journal.jsonl      the conversation, append-only
  assets/            pictures and recordings posted into the conversation
  .codapple/         logs, renders, caches (not in git)
```

### Kinds

A kind (`src/shared/kinds.ts`) names the paint layers, the base under them,
the preview colours, a starter sketch, and guidance for the agent. A map has
ocean under land, mountains, water and rivers; a picture has shapes and lines
on a background. A work starts from a kind and an intention, which becomes
the first message.

### Paint

Paint is data, not instructions: brush strokes per layer (an erasing stroke
cuts what came before on its layer) and labels (names to letter, at a point
or naming an area). It is rough: "about here". The agent interprets it.

## Marks go inside commentary

The person's instructions are messages, and a message is text with marks
inside it: points, paths, areas and arrows, in the order they were made among
the words: "put a castle [point] here, and a road [path] down to the sea".
This is how pointing and talking work together: voice gives a stream of
words with pointing interspersed. Typed messages work the same way: each mark
drawn while composing lands at the caret.

For agents and the CLI a message is one line of markup:
`a castle {point 300,200} and a road {path 300,200 420,260}`.

### Threads and their lifecycle

Every message belongs to a thread. A thread is the unit of work with a state:

```
open ──claim──▶ working ──done──▶ done ──accept──▶ resolved
  ▲               │  │              │
  │             ask  decline        reply (reopens)
  │               ▼  ▼              │
  └──reply── question  declined ────┘ (reply reopens)
```

A reply to a question answers it; a reply after done, declined or resolved
reopens the thread. The agent's own remarks are messages too, with marks of
their own (shown in blue), and the agent can start a thread.

### Voice

The browser's speech recognizer gives live text while the person talks; the
recording goes to the server, which transcribes it with word timings, locally:
Parakeet (parakeet-mlx) when installed, else whisper.cpp
(`src/server/transcribe.ts`). Marks made while talking carry their time from
the start of the audio, and are set among the words by time
(`src/shared/voice.ts`). If the high-quality transcript fails, the live text is
used, its words spread over the recording's length.

While talking the person can paint as well as point. A stroke is painted as
usual and is also a `paint` mark in the message. A gesture that lasts (a
stroke, a dragged path) keeps when it began and ended; when words fall
between, it becomes a span: the mark where it began, an end part (`{/n}` in
markup) where it ended. Timing is approximate by a word or so; the agent reads
the marks in the context of the words and works out what was meant.

## The journal

`journal.jsonl` holds the conversation and the threads' states, append-only,
one JSON entry per line, each stamped with its time and the work's git HEAD:
`message`, `state` (a lifecycle change), `progress` (what the agent is doing
now), `paint` (a paint save, with its commit). Both sides only append, so
neither overwrites the other. A torn last line is skipped until it is whole.

## History

The work's git history is the picture's history. Paint saves are commits
("paint: 2 land strokes; label 'Port Vell'"), made after a pause and before
any message is sent, so a message's commit holds the paint it talks about.
`codapple done` commits the agent's change and records that commit on the
thread. The page can step back to any commit: the paint and conversation as
they were.

## The agent's side

The `codapple` command, run in the work's folder: `read` (the intention,
guidance, paint, threads not resolved, recent history), `wait` (block until a
thread is open), `claim`, `say`, `show`, `ask`, `done`, `decline`, `progress`,
and `render` (dapple renders the sketch; `--thread` draws that thread's marks
over it, numbered as the person sees them, and `--paint` their paint).

Adapters decide who answers (`codapple serve --agent`): **external** (an agent
outside, such as a Claude Code session running `codapple wait` under Monitor),
**claude** (the server runs headless Claude Code whenever a thread is open,
resuming one session), and **mock** (a scripted agent for tests, acting through
the same commands).

## The person's side

`codapple serve <work>` runs a local server and its page. The page is a TEA
app like a dapple sketch: a Model, Msgs folded by a pure `update`, a view, and
effects as data. Every msg and effect is logged, so any moment of a session
can be replayed and rendered exactly. The server watches the folder and
pushes every change over one EventSource; it bundles the sketch with dapple
and the page runs it live under the paint.

## Later

- Animated sketches, with a scrubbable timeline or named situations to look
  at (the Powderhorn map in dapple's gallery is the kind of thing to reach).
- Starting a work from the page (kind, intention, template), and several works.
- Renders of past commits.
