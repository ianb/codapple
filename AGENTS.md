# Working in codapple

Codapple is an editor where a person talks (or types) with rough paint
strokes and pointing marks inside what they say, and an agent draws the picture as a
[dapple](https://github.com/ianb/dapple) sketch and answers. Read
[DESIGN.md](DESIGN.md) for the model; this file is the development loop.

Commands run from this repository's root. Node 24, pnpm, and a dapple clone at
`../dapple` (linked).

## The loop

- `pnpm dev` serves `works/dev` (made if missing) at http://localhost:5310/
  with the mock agent off (`--agent external`). The server restarts when
  `src/` changes (`node --watch`); the page's code rebuilds in memory and open
  pages reload, keeping their state (tools, view, a half-written
  message) through sessionStorage. Add `-- --agent mock` for the scripted agent.
- Look at the page headless, never in the person's browser:
  `node bin/codapple.js dev shot [--script steps.json] [--out x.png]`. Steps
  (`src/dev/drive.ts`) drive the real mouse in work coordinates (`drag`,
  `click`), click elements (`clickOn`), type, press keys, `dispatch` a Msg,
  `waitFor`, and take named `shot`s. The command prints console errors.
- Ask an open page what it holds: `codapple dev state` (its Model) and
  `codapple dev page-log`. Every msg and effect is logged to
  `works/<w>/.codapple/logs/client.jsonl`; `codapple dev replay --session s
  [--upto seq] [--out x.png]` folds that log through `update` in Node and can
  show the result in a headless page: the exact state, re-rendered.
- Server, page and agent logs: `codapple dev logs server|client|agent`.
- `codapple dev demo <dir>` makes a work whose first message holds sample paint, and a request.

## Tests

- `pnpm test`: unit tests, a few seconds: the journal and lifecycle, markup,
  voice interleaving, `update` as msg scenarios, and the CLI on a real work.
- `pnpm test:e2e`: a real server with the mock agent and a headless Chrome as
  the person: paint, point, type, send, the agent's sketch change, accept and
  reopen, state across reload, and talking while pointing and painting through
  a fake microphone (macOS `say` makes the speech) and Parakeet or whisper.cpp. About 10 s. Set
  `CODAPPLE_SHOTS=<dir>` to keep screenshots.
- `pnpm typecheck`.

Pure logic goes where it can be tested without a browser: `src/shared/` (no
Node or DOM) and the page's `update` (`src/client/app/update.ts`, pure: time
arrives on msgs, ids come from the session and a counter).

## Layout

- `src/shared/`: the journal (messages, marks, threads, lifecycle), markup
  (`{point x,y}` inline), kinds (map, picture), the server/page protocol,
  voice interleaving.
- `src/node/work.ts`: a work folder on disk (git, journal, the starter sketch).
- `src/cli/`: the `codapple` command (agent and person sides) and `dev` tools.
- `src/server/`: `codapple serve` (events, bundling, watching, agents,
  transcription, logs).
- `src/client/`: the page: a TEA runtime (`tea.ts`), the app
  (`app/model.ts`, `update.ts`, `view.tsx`), voice capture, the sketch host.
- `src/kinds/<kind>/starter-tea.ts`: each kind's first sketch.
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
read-only. Its `codapple render` and `codapple done` go to the server
(`POST /api/cli`, those two commands only, found by `CODAPPLE_SERVER`), which
runs them outside the sandbox.

## Showing the person

Give links, not file paths: the dev server's URL for the live app, and
private claude.ai artifacts for screenshots, notes and ideas.
