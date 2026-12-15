# Working in codapple

Codapple is an editor where a person talks (or types) with rough paint
strokes and pointing marks inside what they say, and an agent draws the picture as a
[dapple](https://github.com/ianb/dapple) figure and answers. Read
[DESIGN.md](DESIGN.md) for the model; this file is the development loop.

Commands run from this repository's root. Node 24, pnpm, and a dapple clone at
`../dapple` (linked).

## The loop

- `pnpm dev` serves `works/dev` (made if missing) at http://localhost:5310/
  with the mock agent off (`--agent external`). The server restarts when
  `src/` changes (`node --watch`); the page's code rebuilds in memory and open
  pages reload, keeping their state (tools, view, a half-written
  message) through sessionStorage. If works/dev needs migration, the dev
  commands use works/figure-dev and leave the old work alone. Add `-- --agent mock` for the scripted agent.
- Look at the page headless, never in the person's browser:
  `node bin/codapple.js dev shot [--script steps.json] [--out x.png]`. Steps
  (`src/dev/drive.ts`) drive the real mouse in work coordinates (`drag`,
  `click`), click elements (`clickOn`), `select` options, type, press keys, `dispatch` a Msg,
  `waitFor`, and take named `shot`s. The command prints console errors.
- Ask an open page what it holds: `codapple dev state` (its Model) and
  `codapple dev page-log`. Every msg and effect is logged to
  `works/<w>/.codapple/logs/client.jsonl`; `codapple dev replay --session s
  [--upto seq] [--out x.png]` folds that log through `update` in Node and can
  show the result in a headless page: the exact state, re-rendered.
- Server, page and agent logs: `codapple dev logs server|client|agent`.
- `codapple dev demo <dir>` makes a work whose first message holds sample paint, and a request.
- `codapple dev site-title` builds the site page's title from the figure in `src/site/title/`: `site/title.js` (the figure with dapple's browser runtime) and `site/title.png` (its still, shown until the figure draws and where WebGPU is missing). Run it after changing the figure or updating dapple. The still needs a GPU adapter.
- `codapple dev record <storyboard.json> --out <dir>` acts a storyboard (`src/dev/storyboards/`) as the person in a headless page, with a real agent, and keeps every frame; `codapple dev film <dir>` cuts them into `film.mp4` and `poster.jpg`, with each wait for the agent shown in a few seconds. The film on the site (`site/film.mp4`) is `revolution.json`; every recording is a new agent run, so no two are the same. Needs ffmpeg.

The work itself is a figure directory. Keep the manifest, entry and sibling
inputs together. For a pre-migration dev folder, use a fresh directory with
`node bin/codapple.js dev serve works/figure-dev`. Review migrations on
copies with `node bin/codapple.js migrate <copy>` before using `--write`.
The separate SVG source format still uses drawing.svg and work.json.

## Tests

- `pnpm test`: CPU tests of the journal, voice, markup, update, CLI, migration,
  bundling, Dapple manifests and SVG replay.
- `pnpm test:e2e`: GPU checks of done, resize, views, presets and time, plus
  a real server with the mock agent and a headless Chrome as
  the person: paint, point, type, send, the agent's figure change, accept and
  reopen, state across reload, and talking while pointing and painting through
  a fake microphone (macOS `say` makes the speech) and Parakeet or whisper.cpp. Set
  `CODAPPLE_SHOTS=<dir>` to keep screenshots. The [browser checklist](test/e2e/README.md)
  includes map captures on separate ports.
- `pnpm typecheck`.

Pure logic goes where it can be tested without a browser: `src/shared/` (no
Node or DOM) and the page's `update` (`src/client/app/update.ts`, pure: time
arrives on msgs, ids come from the session and a counter).

## Layout

- `src/shared/`: the journal (messages, marks, threads, lifecycle), markup
  (`{point x,y}` inline), kinds (map, picture), the server/page protocol,
  voice interleaving.
- `src/node/work.ts`: a work folder on disk (git, journal, the starter figure).
- `src/cli/`: the `codapple` command (agent and person sides) and `dev` tools.
- `src/server/`: `codapple serve` (events, bundling, watching, agents,
  transcription, logs).
- `src/client/`: the page: a TEA runtime (`tea.ts`), the app
  (`app/model.ts`, `update.ts`, `view.tsx`), voice capture, the figure host.
- `src/kinds/<kind>/figure.ts`: each kind's first figure.
- `src/dev/`: headless Chrome, scripted steps, the demo work.

## Agents

`codapple serve --agent external|mock|claude|codex`. Every adapter acts through the
`codapple` commands (`claim`, `say`, `ask`, `done`, `render`, …), so an outside
agent and a spawned one use the same interface. For an outside Claude Code
session, run `codapple wait` under the Monitor tool in the work folder: it
prints each open thread and exits, which wakes the session; handle the threads,
then wait again. The spawned agent's instructions are
`src/server/agent-prompt.md`.

Codex runs in its workspace-write sandbox, which hides the GPU and keeps `.git`
read-only. Its `codapple render`, `resize` and `done` go to the server
(`POST /api/cli`, those three commands only, found by `CODAPPLE_SERVER`), which
runs them outside the sandbox.

## Showing the person

Give links, not file paths: the dev server's URL for the live app, and
private claude.ai artifacts for screenshots, notes and ideas.

## Drawings with dapple

This project's drawings are made with `@ianb/dapple`; each one is a figure.
Before writing or changing a figure, or answering a question about how to
draw something, read `node_modules/@ianb/dapple/docs/start.md` whole. Its
index names a topic file for each feature (shapes, text, input, symbols,
regions, sound and the rest): open the topic before using the feature,
rather than guessing from SVG, Canvas or p5 or searching this project.
`accepts` declares the figure's inputs. Refresh the manifest with
`pnpm dapple manifest <figure-dir>`. For CPU SVG export, read
`node_modules/@ianb/dapple/docs/svg.md` and use `pnpm dapple svg <figure-dir>`.
To see what a figure draws, run `pnpm dapple run <figure-dir> --out out` and
read `out/transcript.md`, which shows the snapshots; `pnpm dapple --help`
lists the other commands. To put a figure in a page or a React app, read
`node_modules/@ianb/dapple/USING.md`.
