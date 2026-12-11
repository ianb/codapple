# Codapple design

Codapple makes a picture through a conversation. The person paints and writes
on a canvas in a browser page: rough shapes and, mostly, instructions pinned
to places. An agent (Claude Code, or any agent that can run a command and read
files) reads those instructions, draws the picture as a
[dapple](https://github.com/ianb/dapple) sketch, looks at its own renders, and
answers on the same canvas. The first kind of picture is a fantasy map; the
editor itself is not specific to maps.

Status: the journal and the `codapple` command are built (`src/journal.ts`,
`src/cli.ts`, tested in `test/`); the page and its server are not.

## A work is a folder

One picture is a **work**: a folder that is its own git repository. The page's
server and the agent both work in it directly, on the same machine. Nothing is
shipped between them over a protocol; each side reads the files, and each
renders the sketch locally with dapple.

```
my-map/
  work.json          kind ("map"), canvas size, style notes for the whole work
  paint/             what the person painted: one file per layer
  sketch-tea.ts      the agent's drawing: a dapple sketch that reads paint/
  journal.jsonl      the conversation, append-only
  assets/            pictures either side posted into the conversation
```

### Paint

Paint is data, not instructions. For a map the layers are ocean (the base),
land, mountains, water, and rivers (strokes). Shapes are rough: "about here",
not "exactly this edge". The agent may interpret them: roughen a coastline,
make a river run downhill, lay a range along a ridge.

### Annotations

An annotation is text pinned to a place: a point, a painted area, a layer, or
the whole work. It is an instruction ("dark pine forest, elves", "make this
feel older than the rest") with a lifecycle and a thread of messages. Labels
(the names written on the map) are annotations of a kind the agent draws as
lettering.

## The journal

`journal.jsonl` is the conversation and the annotations' state, in one
append-only log. Both sides only append, so neither overwrites the other.
Every entry records `at` (time), `by` (`person` or `agent`), and `commit`, the
work's git HEAD when it was written, so the conversation and the history line
up. Entries:

- `annotate`: a new annotation, with its place and text (person).
- `reply`: a message in an annotation's thread (either side).
- `state`: a lifecycle change (either side; see below).
- `say`: an agent note, in a thread or loose on the canvas at a place.
- `show`: a picture in a thread or at a place: a crop, a before and after, a
  "do you mean like this?".
- `progress`: what the agent is doing now ("rendering", "second take on the
  forest"), shown live and not kept in a thread.

An annotation's state is its latest `state` entry.

### Lifecycle

```
open ──claim──▶ working ──done──▶ done ──accept──▶ resolved
  ▲               │  │              │
  │             ask  decline        reopen
  │               ▼  ▼              │
  └──answer── question  declined ───┘ (reopen)
```

- `open`: the person made or reopened it, or answered a question. The agent
  should pick it up.
- `working`: the agent claimed it.
- `question`: the agent asked something and waits for the person.
- `done`: the agent finished; the entry names the commit that did it.
- `declined`: the agent won't or can't, and says why.
- `resolved`: the person accepted the result.
- `stale` (a flag, not a state): a resolved annotation whose place was
  painted over since.

## History

The work's git history is the picture's history.

- The person's edits are committed by the server on submit ("paint: 2 strokes
  of mountains; annotate 'Port Vell'").
- The agent's changes are committed by `codapple done`, which records the
  commit on the annotation it finished.
- The page can step back through the commits: that commit's paint, its render
  (cached by commit), and the conversation as it stood.

## The agent's side

A command, `codapple`, run in the work's folder:

- `codapple wait`: block until an annotation is `open`, print it, exit. The
  agent runs it under its Monitor tool; the output wakes the session, the agent
  handles the annotation and starts the wait again.
- `codapple claim <id>`, `ask <id> "…"`, `done <id> "…"` (commits),
  `decline <id> "…"`.
- `codapple say "…" [--on <id>] [--at x,y]`, `show <png> [--on <id>] [--at x,y]`,
  `progress "…"`.
- `codapple read`: the paint, the open annotations and what changed since the
  agent's last commit.

The agent renders with `dapple run` as usual and looks at the frames itself;
the page re-renders on its own when `sketch-tea.ts` changes.

## The person's side

`codapple serve <work>` runs a local TypeScript server and its page: the canvas
with paint tools and annotation tools, the agent's latest render beside or
under the paint, threads at their places, the agent's progress, and the
history to step through. The server watches the work's folder and pushes
changes to the page.

## Decisions so far

- A separate project that depends on dapple (`link:../dapple` while both
  change).
- No MCP and no channels: the folder is the interface, and Monitor running
  `codapple wait` is the wake-up.
- One append-only journal rather than state files, so the two sides never
  write the same file.
- Git commits as the history, tied to annotations.
