# Codapple

Make a picture by talking it through. You talk or type, painting rough
shapes and pointing at places on a canvas as you go; an agent draws the picture with
[dapple](https://github.com/ianb/dapple), looks at what it drew, and answers on
the same canvas. The first kind of picture is a fantasy map.

Early: see [DESIGN.md](./DESIGN.md). Needs Node 24, pnpm, and a dapple clone
next to this one (`../dapple`).

Talking needs a local transcriber for word timings: `uv tool install
parakeet-mlx` (Apple silicon; the model downloads on first use), or whisper.cpp
(`whisper-cli`) with `~/.cache/whisper/ggml-small.en.bin`. Without either, the
browser's live transcript is used.

## Start a figure

```sh
pnpm install
node bin/codapple.js init works/harbor --medium dapple --kind map --title Harbor
node bin/codapple.js serve works/harbor --agent external
```

Open [the editor](http://localhost:5310/). From the work folder an external
agent runs `codapple read` and `codapple wait` with this repository's bin on
PATH. Use `--agent mock` for a scripted reply. In a studio, use
`codapple studio new Harbor --medium dapple`.

A Dapple work is a figure directory. Edit `figure.ts` and the authored parts
of `dapple.json`. Dapple copies `accepts` and `size` from code into the manifest.
`accepts` declares which inputs the figure receives. A moment's `inputs`
names a sibling recording. Codapple keeps its own metadata in `hosts.codapple`.

Supported untimed figures display as SVG automatically. From this repository,
`pnpm dapple svg works/harbor --out harbor.svg` exports the initial drawing
without a GPU. Add `--moment start` to export a named moment. Check for
[omissions and visual differences](https://github.com/ianb/dapple/blob/main/docs/svg.md#renderer-coverage).
Choose `--medium svg` to edit `drawing.svg` itself as the source.

Use the hand tool for figure input. A figure's parameters are in the sidebar.
A figure with time has a time bar by the drawing: play, pause (space),
restart and a scrubber. For a loop, set `hosts.codapple.durationSeconds` in
`dapple.json` to the length of one pass in seconds. The initial range covers
at least five seconds and expands with playback. A soundtrack uses the
length of the recording. Editing the range leaves the animation running.
A preset is a named state (a moment in `dapple.json`):
choose one to start the figure live at it, or Save preset to keep the state
on show. Each message keeps the figure's state when it was sent, and its tag
brings the figure back to it. The agent's reply can offer states to click:
`[with the winds on](state:winds=true&tick=240)`, or a whole run from an
inputs file it wrote, `[after the press](state:inputs=tour.json&tick=40)`.
Presets the agent adds to `dapple.json` appear in the menu at once, without
restarting the figure. In the work, `codapple render`
refreshes the manifest and renders the preview. Try `codapple render --moment
start`, `codapple render --message <id>` for the state a message was sent on,
or `codapple render --inputs tour.json` for a sequence. For timed
figures, `--ticks 41` includes tick 40. Rendering Dapple PNGs needs a GPU
adapter. See [the design](DESIGN.md) for the recording limits and formats.

## Upgrade an existing work

Review a copy first. From this repository, run
`node bin/codapple.js migrate <copy>`. The default is a dry run. Add
`--write` to install the conversion with local backups. No commit is made.
Look at the result, check any warnings, then commit the reviewed changes in
the work. Standalone SVG works need no conversion.

`pnpm typecheck` and `pnpm test` check the code and CPU behavior.
`pnpm test:e2e` needs local servers, headless Chrome, GPU access and the
voice tools above. See the [browser checklist](test/e2e/README.md) for
headless screenshots and [AGENTS.md](AGENTS.md) for the development loop.

### Pasting a reference

Paste a PNG, JPEG or WebP (up to 16 MiB each) into the message box. A numbered mark goes at the caret. Click its preview above the box for the full image, or remove the mark with ×. Pasted files wait in the drawing’s local `.codapple/pastes/` directory. Opening a drawing clears unsent files older than seven days. Sending moves the images into `assets/` so the agent can open the paths shown by `codapple thread`. The agent’s next `codapple done` commits those images to the drawing’s Git history.
