# Codapple design

Codapple makes a picture through a conversation. The person talks or types,
painting rough intent and pointing as they go; an agent (Claude
Code, or any agent that can run a command and read files) draws the picture as
a [dapple](https://github.com/ianb/dapple) sketch, looks at its own renders,
and answers on the same canvas. A fantasy map is the first kind of picture;
the editor is not specific to maps.

## A work is a folder

One picture is a **work**: a folder that is its own git repository. The page's
server and the agent both act on it directly, on the same machine; each side
renders the drawing locally.

```
my-map/
  work.json          kind, medium, title, intention (what the person set out to make), size
  sketch-tea.ts      the agent's drawing, as a dapple TEA sketch (and any files beside it)
    or drawing.svg   …or as one static SVG, by the drawing's medium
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

### Mediums

A drawing is made as one of two mediums, named when it is made (`init
--medium`, `studio new --medium`) and kept in `work.json`; a work without
one is a dapple sketch, as all were before. A **dapple** drawing is
`sketch-tea.ts`: code, bundled for the page, that can move, take input and
draw the view. An **svg** drawing is `drawing.svg`, one static file the
agent edits by hand (`src/node/svg.ts`):

- The page shows it as an `<img>` (served with a sandboxing CSP), so nothing
  in it runs, and the browser redraws it sharp at any zoom.
- The server checks it before showing it: well-formed XML, an `<svg>` root,
  no `<script>`, nothing from the web. A bad edit leaves the last good one up.
- `codapple render` rasterizes it in headless Chrome (no GPU), as an image,
  in a child process (`codapple raster`); marks and `--view` are placed by
  codapple around it. `resize` rewrites the root's width, height and viewBox.
- The agent's instructions are shared, with a part per medium
  (`agent-prompt-dapple.md`, `agent-prompt-svg.md`).

The rest (the conversation, marks, paint, done, history) is the same for both.

### Paint is part of a message

Paint is not a saved layer the person edits: it is something they say. A
stroke on one of the kind's layers ("land like this", "mountains here"), an
erasing stroke ("none of that here") and a label (a name to letter at a
place) are marks in the message being written, like points. Nothing is saved
while painting: the strokes wait in the message, undo and redo take them out
and put them back, and they go to the agent when the message is sent. The
agent copies what it keeps into its sketch's own data (`codapple strokes
<thread>` prints a thread's strokes in full) and draws the picture from that.
Paint is rough, "about here"; the agent interprets it.

## Marks go inside commentary

The person's instructions are messages, and a message is text with marks
inside it: points, paths, areas, arrows, strokes and labels, in the order they were made among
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

The page shows none of this as threads: a drawing has one conversation. All
the person sends goes to the thread `chat`; the intention and a studio
agent's requests are threads of their own, and every thread's messages are
shown together in time order (`conversation()` in `src/shared/journal.ts`).
The page shows where the agent stands (waiting, working, asking) and nothing
for done; there is no accept. The states remain how the agent knows what is
still owed. The person's text keeps its line breaks; the agent's is Markdown,
rendered by marked and cleaned by DOMPurify (`src/client/app/markdown.tsx`).

### Zoom and views

Each message keeps the view it was sent from (`SeenView`: the work point at
the stage's top left, the zoom, the stage's size), so the agent can tell a
lake from an inlet on it; `codapple thread` prints it with the `render --view`
flags that show the same window. Most drawings are one picture at the work's
size, which zooming enlarges. A drawing that declares a text param `view`
draws the view itself, for more detail closer in: its canvas is the stage,
the page sets `view` to "x y scale" as the view moves and clips it to the
work's edges (`src/client/app/sketch-host.tsx`), and a change in the stage's
size mounts it again. "" is the whole work at its size, as `done` renders it.
It is told the view only once the view holds still (180 ms): while the person
pans or zooms, its last drawing is slid and scaled to follow, over a second
copy of the drawing that draws the whole work once and zooms like a picture,
so what the slide uncovers is not blank. A redraw per movement made a busy
map stutter.

### Voice

The browser's speech recognizer gives live text while the person talks; the
recording goes to the server, which transcribes it with word timings, locally:
Parakeet (parakeet-mlx) when installed, else whisper.cpp
(`src/server/transcribe.ts`). Marks made while talking carry their time from
the start of the audio, and are set among the words by time
(`src/shared/voice.ts`). If the high-quality transcript fails, the live text is
used, its words spread over the recording's length.

While talking the person can paint as well as point; each stroke is a
`paint` mark among the words. A gesture that lasts (a
stroke, a dragged path) keeps when it began and ended; when words fall
between, it becomes a span: the mark where it began, an end part (`{/n}` in
markup) where it ended. Timing is approximate by a word or so; the agent reads
the marks in the context of the words and works out what was meant.

## A studio is a folder of works

A studio (a folder with `studio.json`) is one git repository holding its
drawings: a drawing is a folder with a `work.json`, and other folders are
groups (`maps/isles`). Drawings do not nest. Every git command on a drawing
is scoped to its folder, so each keeps its own history; a moved drawing
records where it was (`formerly` in work.json), and its history and past code
follow it there.

`codapple serve <studio>` serves the front page and each drawing at
`/d/<path>/`, opened with its own agent session on its first visit (or when
the studio agent gives it something to do). The page asks for everything
under its own folder, so a drawing served alone (at `/`) and in a studio run
the same code.

The front page shows the drawings by group, the kinds a new drawing can be
(size, paint layers, a link to the starter sketch), and a conversation with
the **studio agent**. That agent does not draw: with `codapple studio …`
(`new`, `tell`, `mv`, `cp`, `rename`, `rm`, `list`, `kinds`, `template`,
`reply`) it starts drawings, whose intention becomes the first message for
their own agent, passes requests on, and reorganizes. While the studio is
served those commands run in the server, which closes a drawing before moving
or removing it; each is a commit. Its instructions are
`src/server/studio-prompt.md`; its conversation is the studio's own
`journal.jsonl`.

Every agent can read the whole studio. The studio's `AGENTS.md` (which its
`CLAUDE.md` includes) holds instructions every drawing's agent follows; Codex
and Claude Code each find it themselves.

## The journal

`journal.jsonl` holds the conversation and the threads' states, append-only,
one JSON entry per line, each stamped with its time and the work's git HEAD:
`message`, `state` (a lifecycle change), `progress` (what the agent is doing
now); older works also have `paint` entries, from when paint was saved on
its own. Both sides only append, so
neither overwrites the other. A torn last line is skipped until it is whole.

## History

The work's git history is the picture's history: `codapple done` commits the
agent's change and records that commit on the thread. The page can step back
to any commit: the drawing (the sketch as it was, built again) and the
conversation as they were.

## The agent's side

The `codapple` command, run in the work's folder: `read` (the intention,
guidance, threads not resolved, recent history), `wait` (block until a
thread is open), `claim`, `say`, `show`, `ask`, `done`, `decline`, `progress`,
`strokes` (a thread's strokes and labels in full), and `render` (dapple
renders the sketch; `--thread` draws that thread's marks, strokes and labels
over it, numbered as the person sees them).

Adapters decide who answers (`codapple serve --agent`): **external** (an agent
outside, such as a Claude Code session running `codapple wait` under Monitor),
**claude** (the server runs headless Claude Code whenever a thread is open,
resuming one session), **codex** (the same with `codex exec`, sandboxed; the
server runs `render` and `done` for it, since the sandbox hides the GPU and
keeps git read-only), and **mock** (a scripted agent for tests, acting through
the same commands).

## The person's side

`codapple serve <work>` runs a local server and its page. The page is a TEA
app like a dapple sketch: a Model, Msgs folded by a pure `update`, a view, and
effects as data. Every msg and effect is logged, so any moment of a session
can be replayed and rendered exactly. The server watches the folder and
pushes every change over one EventSource; it bundles the sketch with dapple
and the page runs it live under the marks.

## Later

- Animated sketches, with a scrubbable timeline or named situations to look
  at (the Powderhorn map in dapple's gallery is the kind of thing to reach).
- Starting a work from the page (kind, intention, template), and several works.
- Renders of past commits.
