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
  tour-inputs.json   example sibling recording, referenced by a preset (a moment)
  journal.jsonl      append-only conversation
  assets/            images and audio posted into the conversation, and under
                     inputs/ the recorded inputs of the states messages were sent on
  .codapple/         ignored logs, bundles, render output and local sessions
```

The author owns title, description, moments (the presets), preview and renderer preferences.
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

### Mounts, presets, time and state

The owner asked for this on 14 December 2026:

> "OK, in codapple I want to add the notion of preset inputs. These are a
> set of inputs, including being able to set time and stuff, and a label for
> that. Also I'd like to be able to pause and start time (for figures that
> use time) in the drawing. And when commenting it should indicate the
> inputs, either generally, or add them to the point (e.g. if not paused, the
> point added is also the time and other inputs at the moment it is added).
> We should also probably make parameters exposed in some fashion."

and, the same day: "if there's time, then there should be a scrubber on time.
It might not be able to go into the future (without actually playing time
forward), but... could or something, if you can figure it out", and "ideally
parameters go in the sidebar with the other tools. Might require some layout
improvements or special layout handler for codapple." After seeing the
controls over the top of a map, the same day: "stuff like presets should be
more in the sidebar and not overlaid on the figure itself...?"

What follows is how the agents built it; the choices are theirs, not the
owner's, except where his words above say so.

A mount is a running instance. The figure's `accepts` export (type
`AcceptsDecl`) is available as `mount.accepts`. Omit it or use `{}` for a
still. Declare `pointer: ["down", "up"]` for press and release, or either
alone. A drag already includes both. The hand tool passes interaction to the
figure. A declared drag takes precedence over a hand pan, and the middle
button still pans the sheet. Dapple's own transport and settings panel are
off: the page drives the figure through dapple's mount handle
(`src/client/app/live.ts` holds the one on show).

**Nothing is laid over the drawing.** The figure's controls are sections of
the tool sidebar, under the tools, in this order: Time (a figure with time),
Presets (every dapple figure, so its state can always be saved), Figure (what
it takes from the person, such as "down · keys: r", and its summary when it
gives one) and Parameters (when it declares any). The sidebar is 184 px wide
(it was 168), and each section is stacked rows of fixed height: a section is
the same size playing or paused, with a name typed, a preset chosen or a
notice up, and a long preset name, notice or summary is cut short with its
whole text in a title. The status ("At rest", "Asleep until tick N") and a
save's or delete's notice each have a line that is there whether or not it
says anything. In a short window the sidebar scrolls as one column.

**Parameters** are in the sidebar, under the tools
(`src/client/app/params-panel.tsx`): one control per param the figure
declares in `accepts.params`, with its `label` and `hint`. Params the host
owns are not shown: `view`, and any declared `panel: false`. A figure with no
params has no section. The section takes the height the tools leave and
scrolls within it; each value's readout has a fixed width, so a changing value
moves nothing. A control the figure also places on the canvas (`d.control`)
shows in both places.

**Time.** A figure with time has a Time section in the sidebar
(`src/client/app/figure-controls.tsx`): Play or Pause, Restart, a scrubber and
the tick against the furthest tick reached, each in a fixed row. Space plays
and pauses unless the focus is in text, a menu or a checkbox (making a mark
puts the caret in the message, where a space is a space). Dragging the
scrubber pauses, and the drawing follows the drag: back, dapple replays the
recorded inputs to that tick, so the state is the one that was there; past the
furthest tick it plays time on with no inputs (the track covers at least five seconds or the
authored `hosts.codapple.durationSeconds`, whichever is longer. Paused
or behind, it also allows seeking beyond the recorded ticks). What was recorded after
the tick on show is kept, and plays again, until something is done to the
figure at an earlier tick: then the later recording is gone, like an edit
after an undo. A pending absolute alarm is shown as asleep until its tick. At
rest means the mount has no pending inputs or wake.

**A preset** is a named state of the figure, and it is a dapple manifest
moment: one concept and one stored form (`moments` in `dapple.json`), so
`dapple run --moment`, `codapple render --moment` and any dapple host replay
the same recipe. A recipe is a seed, starting params, an optional sibling
inputs file and the position `at`. Choosing a preset mounts the figure live
at it, through dapple's `moment` mount option (the server serves the recipe's
inputs file to the page): paused when it has time, and it plays on from
there. The menu shows a preset's name only while the figure is exactly at it;
"From the start" mounts it afresh.

Save preset (a name field and a button, always there) keeps the state now:
the seed, the recorded inputs as a sibling file, the params the run started
with, and the tick. Dapple validates the recipe and the candidate manifest
before it is installed. Saving does not start the figure again: it runs on,
and is at the new preset when it was saved exactly as it stood. Three cases differ:

- Paused, with something changed at the tick on show (a param set, a press),
  or at tick 0: dapple records an input at the tick the figure waits at, and
  a recipe ends on a whole tick, so the preset is one tick later than the
  picture. The page says so.
- A figure without time whose every recorded input set a param it is not
  notified of: the preset is the param values alone, with no inputs file
  (one that reads a clock or the motion setting keeps a file for those
  lines). The preset then starts the figure with those values, where the
  live figure started with its defaults and was changed: a figure whose
  `init` reads its params, without being notified of changes, can differ.
  An independent review advised against this shortcut for that reason; the
  agent kept it, since a preset of values alone is readable in `dapple.json`.
- A figure that draws the view: the preset keeps the view as its `view`
  param, and choosing it moves the editor's view there (the editor owns that
  param). Its pointer, wheel and pinch inputs are left out, since they are in
  the pixels of the window they were made in; the page says how many.

Delete removes the preset the figure is at (a second click confirms), and its
inputs file when Save preset wrote it (an authored recording stays). The
preview's preset cannot be deleted: renders use it. A preset's name is one
line of at most 60 characters and does not start with `@`.

**A message keeps the state it was sent on** (`figure` in its journal entry,
`FigureAt` in `src/shared/journal.ts`): the seed, the param values (without
`view`), for a timed figure the tick and whether it was paused, the preset's
name when the state was exactly a preset, and the recipe that replays it. The
recorded inputs are saved under `assets/inputs/`, named by their content, so
the same recording is one file. A recording over 2 MB is not kept: the entry
says how large it was, and the replay is then the ticks alone from the state's
params. The server checks the posted state field by field and refuses a
malformed one. The state is read from the figure as the message is posted,
since the figure, like the clock, is outside the page's model: the page's
log has the message without it, and what is done in the Time section and to the
parameters is not in the log either, so a session's log replays the page
but not the figure's state.

A mark begun while the figure plays keeps the tick it was begun at, and its
param values where they differ from the message's. While paused, the
message's state covers every mark. In markup the tick ends the mark:
`{point 300,200 @240}`.

On the page a message shows a tag of its state ("tick 240 · paused · Winds
on", naming only params that differ from their defaults); a mark made at
another tick shows that tick on its chip. Clicking the tag starts the figure
at that state, live: the figure as it is now, with the old recipe, so after
the agent has changed the figure it is that recipe on the new figure, and a
recipe the figure no longer accepts is refused with a notice. For the agent, `codapple thread` prints the state and
`codapple render --message <id>` renders it (with `--mark <n>`, the tick mark
n was made at); `codapple read` lists the parameters and presets. A state
line is the page's record, says so, and is never shown as the person's words;
text that comes from the figure (a param's label or value, a preset's name)
is put on one line. A mark's tick is replayed from the message's recording,
so a mark made after the tick the message was sent on (the person went back
before sending) cannot be rendered, and `codapple thread` says so; a restart
or another preset between a mark and the send is not detected. `--mark`
takes the number `codapple thread` prints, which counts within a thread,
where the page counts across the conversation.

### A change to the presets does not restart the figure

The owner asked on 14 December 2026: "can the agent update the presets, and
they'll appear live in the editor?" They do. How is the agents' choice:

The figure's `version` is a hash of what the figure is and how it mounts:
its bundled code and the manifest fields a mount reads (`accepts`, `size`,
`images`, `sound`, `summary`, `inputVersion`, `presentation`, `renderers`). A
new version mounts the figure again. Everything else in `dapple.json`
(`moments`, `preview`, `title`, `description`, `credits`, `sources`,
`hosts`) and the presets' inputs files reach the page as a new manifest under
the same version: the Presets menu, the sidebar and what a state link
resolves against follow, and the figure on show keeps its tick, params and
pause. (A changed title is therefore not in the figure's accessible
description until it next mounts.) The server also sends each preset's
revision, a hash of its recipe and inputs file (`FigureState.presets`): when
an agent edits or deletes the preset the figure is at, the menu stops saying
the figure is at it, and nothing restarts. Save preset from the page writes
the manifest the same way, so it no longer starts the figure again; the
figure, saved exactly as it stood, is then at that preset. The version still
names the cached bundle (`.codapple/figures/<version>.js`), guards `POST
/api/preset` and the preset inputs route, and is what history builds per
commit.

### State links

The owner, 14 December 2026: "I kind of want the agent to be able to respond
with input states that you can select, that will take you to that state. So
it can be like "see here [when the check is checked](?state={checked:true})"
or something like that, however the points are being made."

The form is the agents' choice: a Markdown link whose target names the state,
`[when the winds are on](state:winds=true&tick=240)`, a query string after
`state:` (`src/shared/state-link.ts`). It is a link around words, as in the
owner's example, and the agent's replies are Markdown already; a query string
has no braces, which the message markup keeps for marks. The link stays in the
message's text as written, so it goes through the journal and the CLI's
markup unchanged, and titles show its words.

After reading that a link named a preset, a message's state, params, a tick,
a seed or a view, the owner asked the same day: "why can't it link to an
entire state?" So a link carries every field a dapple moment recipe has, and
names any state a preset can, without a preset being added:

- `inputs=<file>` replays an inputs file beside `figure.ts` that the agent
  wrote (the file a moment's `inputs` names, the lines `codapple render
  --inputs` takes): presses, keys, buttons, a param set at a tick. With
  `tick=<n>` it is replayed to that tick; without, to its end as a moment
  without `at` is. The link's params are the values the run starts with.
- `clock=<date>` or `clock=<instant>&zone=<zone>`, and `motion=reduced|full`,
  for a figure that reads them.
- `at=<n>` for a figure without time: the first n inputs.
- `play=true`: play on from the state instead of waiting there.

The file is read from the work folder when the link is clicked (`GET
/api/inputs?file=`, a JSON file directly in the folder, by name), committed
or not: `say` does not commit and `done` does. The link holds the file's
name, not its content, so a later edit to the file changes what the link
shows, and a deleted file makes the click fail with a notice. Stepped back in
history the drawing is the commit's, for looking, and a link (or a message's
tag) starts nothing; back at now, a link in an old reply replays the file as
it is in the folder now, not as it was at that commit. When the agent writes
the link, dapple checks the run as it checks a preset's: the file is in the
folder, parses, and each line is one the figure accepts, with the link and
the line named in the refusal.

What a link still cannot name, and why: the window a drawing that draws the
view was in (its pointer inputs are in that window's pixels, so an inputs
file for one is tied to a window size the link does not set); and the
person's later inputs after a `play=true` (a link is a state, not a session).

The keys: `preset=<name>` (start from that preset), `message=<id>` (from the
state the person sent that message on), the figure's params by name (starting
values, typed against `accepts.params`: true or false, a number in its range,
one of a select's options, text), `tick=<n>` for a figure with time (the run
of n ticks from the start, the preset or the message, with no other inputs;
paused there), `seed=<n>`, and `view=x,y,scale` (moves the editor's view, for
any drawing). `param.<name>=` sets a param called like one of the other keys.
With no tick, preset or message, a figure with time starts afresh with those
params and plays, as it does when it loads.

`say`, `ask`, `done` and `decline` check every state link in the agent's text
against the figure as it is and refuse one it cannot take, naming the link,
the problem and what would fit (the params, the presets, a value's range), so
it is fixed before the person sees it. `codapple render --state
"winds=true&tick=240"` renders the state a link names.

A link written inside Markdown code (a code span or a fenced block) is code:
not offered, not checked.

On the page a state link is a chip in the agent's blue, a button (it has the
role and the keys of one) and never an address: its HTML is written by the
page from escaped text after the Markdown is cleaned. A click starts the live
figure at the state, by the path presets and message tags use, and the
sidebar shows its values. The link is resolved again at the click, against
the figure as it is then: one that no longer applies (a param gone, a preset
deleted) starts nothing and a notice says why.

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
over it, numbered as the person sees them; `--message` renders the figure in
the state a message was sent on; `--param name=value` sets a starting param).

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

- A recording of a figure that draws the view, portable between windows: its
  pointer inputs are left out of presets and message states today.
- A figure that draws the view and has time: the whole-work copy under it is
  paused at its start, so a pan can uncover another tick.
- A mark's own recording (the run and position it was made on), so a mark
  survives a restart or a scrub back before the message is sent.
- One numbering of marks for the page and the CLI.
- The built-in keys: Enter sends from a focused control, as before this
  change.
