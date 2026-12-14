# Codapple design

Codapple makes a picture through a conversation. The person talks or types,
painting rough intent and pointing as they go; an agent (Claude
Code, or any agent that can run a command and read files) draws the picture as
a [dapple](https://github.com/ianb/dapple) figure, looks at its own renders,
and answers on the same canvas. A fantasy map is the first kind of picture;
the editor is not specific to maps.

## A work is a folder

A **work** is the unit a person and an agent share. For Dapple the work
**is the figure directory**. That keeps existing helper imports, sibling
images, Git paths and links from the journal stable. A Dapple host can open
the same directory without Codapple. A work has its own Git repository or
shares the enclosing studio's.

```
my-map/
  figure.ts          Dapple entry module, with sibling *-tea.ts helpers and images
  dapple.json        manifest, including hosts.codapple
  tour-inputs.json   example sibling recording, referenced by a moment
  journal.jsonl      append-only conversation
  assets/            images and audio posted into the conversation
  .codapple/         ignored logs, bundles, render output and local sessions
```

The author owns title, description, moments, preview and renderer preferences.
Codapple stores kind, original intention and previous studio paths (`formerly`)
under `hosts.codapple`. The intention stays in the person's words even when
the description changes. The entry exports logical `size`. Dapple generates
the mirror of `size`, `accepts`, images, sound, summary and the digest. Render
refreshes that mirror. Done also checks the manifest and every declared
renderer check before committing the figure, inputs and journal.

### Kinds

A kind (`src/shared/kinds.ts`) names the paint layers, the base under them,
the preview colours, a starter figure, and guidance for the agent. A map has
ocean under land, mountains, water and rivers; a picture has shapes and lines
on a background. A work starts from a kind and an intention, which becomes
the first message.

### Source formats and renderers

`init` and `studio new` take `--medium dapple|svg`. A Dapple figure may be
still, interactive, or timed. The editor passes the manifest to Dapple, which
chooses SVG for a supported untimed first drawing, or WebGPU for animation
and unsupported features such as bristle strokes. A renderer preference can
override that choice. `pnpm dapple svg <figure-dir>` exports the initial
drawing on the CPU. Add `--moment NAME` for a replay. Effects, blends, erase,
ink and stamp brushes are supported with visual differences. See Dapple's
[renderer coverage](https://github.com/ianb/dapple/blob/main/docs/svg.md#renderer-coverage)
for the differences and omissions.

The standalone SVG medium keeps `drawing.svg` and `work.json`. Here the XML
itself is the source a person can take away or edit. Generating SVG from
TypeScript cannot preserve that editing workflow or arbitrary SVG features.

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
agent copies what it keeps into its figure's own data (`codapple strokes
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
size, which zooming enlarges. A drawing that declares a text setting `accepts.params.view`
draws the view itself, for more detail closer in: its canvas is the stage,
the page sets `view` to "x y scale" as the view moves and clips it to the
work's edges (`src/client/app/figure-host.tsx`), and a change in the stage's
size mounts it again. "" is the whole work at its size, as `done` renders it.
It is told the view only once the view holds still (180 ms): while the person
pans or zooms, its last drawing is slid and scaled to follow, over a second
copy of the drawing that draws the whole work once and zooms like a picture,
so what the slide uncovers is not blank. A redraw per movement made a busy
map stutter. The slide lets go in the frame the figure presents the new view
(dapple's `surface.presents` counts frames), not a frame guessed from when it
was asked: on a slow page the guess came first and the old drawing showed
unslid, a jump back and forth at the end of a pan. Slid right off the stage,
the figure waits in place unseen, since dapple puts a figure that is off
screen to sleep and it would never draw.

When dapple draws the figure as live SVG, what moves is a still of it: its
SVG drawn once into a canvas (`src/client/app/figure-still.ts`). The copy
under shows its still always; the figure that draws the view shows its own
while it slides and the live SVG at rest. A still is made 60 ms after each
new drawing and after input, and takes about 200 ms more, so a move begun
sooner slides the live SVG until the still is ready. Measured on a map of
10,000 SVG elements (14 December 2026, headless Chrome): with two live
copies Chrome spent 100 to 125 ms on each moved frame, nearly all of it
making compositor layers again (`Layerize`); with stills, 8 to 10 ms. The
cost came from dapple's clipped groups (`opacity="0.9999"` with a
`clip-path`) around large parts of the map, and any change of transform on
the page paid it. A figure on the GPU is a canvas already and has no still.

### Mounts and moments

A mount is a running instance. The figure's `accepts` export (type
`AcceptsDecl`) is available as `mount.accepts`. Omit it or use `{}` for a
still. Declare `pointer: ["down", "up"]` for press and release, or either
alone. A drag already includes both. The hand tool passes interaction to the
figure. A declared drag takes precedence over a hand pan, and the middle
button still pans the sheet. The editor keeps Dapple's settings panel and
transport outside the zoom transform. Only timed mounts have transport.
A pending absolute alarm is shown as asleep until its tick. At rest means
the mount has no pending inputs or wake. The summary describes the latest
reported state.

Each moment's optional `inputs` names a sibling inputs file. The moment
menu replays a manifest recipe from initialization through
Dapple's headless runner. It displays the final snapshot from `captures.json`.
This includes held images, initial settings and untimed sequences. Messages
sent on that snapshot name the moment alongside the view. Choosing Live
figure mounts afresh. Resuming a replay in place would require browser seek.

Keep moment saves the runtime's inputs file with seed and, for time, the
last completed tick (count minus one). Dapple validates a candidate manifest
before the editor installs it. The files stay in the work for the next
commit. An edit while paused can be ahead of the last completed tick.
In that case play through a tick first. A figure that draws a stage-sized
view needs a portable recording of its initial viewport and size before
it can offer Keep moment. An inputs file alone cannot reproduce that mount.

### Migration

`codapple migrate <work>` builds a temporary figure, reads Dapple's type
diagnostics, transforms the TypeScript and checks the result and moment
recipes. The SVG probe reports unsupported features. Review complex input
handling, geometry, miter joins and visual results, especially on GPU.
Unresolved diagnostics block installation. `--write` moves replaced files
under `.codapple/before-migration-*` and installs the conversion without a
commit. The journal and existing Git history stay intact. Old commits with
only the retired entry have no runnable figure for this version of the editor.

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
drawings: a drawing is a figure directory or a standalone SVG work, and other folders are
groups (`maps/isles`). Drawings do not nest. Every git command on a drawing
is scoped to its folder, so each keeps its own history; a moved drawing
records where it was (`formerly` in the host metadata), and its history and past code
follow it there.

`codapple serve <studio>` serves the front page and each drawing at
`/d/<path>/`, opened with its own agent session on its first visit (or when
the studio agent gives it something to do). The page asks for everything
under its own folder, so a drawing served alone (at `/`) and in a studio run
the same code.

The front page shows the drawings by group, the kinds a new drawing can be
(size, paint layers, a link to the starter figure), and a conversation with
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
to any commit: the drawing (the figure as it was, built again) and the
conversation as they were.

## The agent's side

The `codapple` command, run in the work's folder: `read` (the intention,
guidance, threads not resolved, recent history), `wait` (block until a
thread is open), `claim`, `say`, `show`, `ask`, `done`, `decline`, `progress`,
`strokes` (a thread's strokes and labels in full), and `render` (dapple
renders the figure; `--thread` draws that thread's marks, strokes and labels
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
app like a dapple figure: a Model, Msgs folded by a pure `update`, a view, and
effects as data. Every msg and effect is logged, so any moment of a session
can be replayed and rendered exactly. The server watches the folder and
pushes every change over one EventSource; it bundles the figure with dapple
and the page runs it live under the marks.

## Later

- Resume a live mount at a replayed moment when Dapple offers that operation.
- Record the logical viewport for figures that draw the editor's view.
