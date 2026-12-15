# Headless browser checklist

Run from Codapple on the Mac outside the sandbox, with Node 24, pnpm, the
linked Dapple checkout, Chrome and GPU access. For voice, have `say`, `ffmpeg`
and either Parakeet or whisper.cpp with a local model ready. Set
`CODAPPLE_CHROME` to a Chrome executable if auto-detection fails.

```sh
cd ~/src/codapple
unset CODAPPLE_SERVER
export CODAPPLE_SHOTS="$(mktemp -d "${TMPDIR:-/tmp}/codapple-shots.XXXXXX")"
echo "$CODAPPLE_SHOTS"
pnpm test:e2e
node --import tsx test/e2e/map-shots.ts ../drawings/maps
```

Run these in sequence. The tests use temporary repositories and loopback
port 0 (OS-assigned). The map script copies the three works into a fresh
temporary directory, migrates the copies, then serves and closes each in
turn with the external agent. It prints the temporary directory and PNGs.
No command needs the studio on 5310.

## Suite screenshots

| PNG | Check |
| --- | --- |
| `loop-done.png` | Blue map with the mock caption at the bottom, castle request with point and land chips in chat, agent reply, no working badge or playback controls. |
| `voice-composed.png` | Unsent castle transcript with a point and a water stroke spanning words, including the closing chip. |
| `light-live.png` | Gold circle at rest. Nothing over the drawing but its own "Click to use keys". In the sidebar: Time (Pause, restart, scrubber, tick 16, "At rest"), Presets, Figure ("up · keys: r" and a true `lit` summary) and the Light button under Parameters. |
| `light-preset.png` | Same gold circle with the preset Lit in the Presets menu and "Saved “Lit”" on the notice line; Time shows Play at the same tick. The sections are where they were in `light-live.png`. |
| `presets-1-playing.png` | A timed figure playing: Time shows Pause, the scrubber and the tick; Presets, Figure and Parameters (Speed, Winds, Look, Gust) follow down the sidebar. Nothing is over the drawing. |
| `presets-2-paused-params.png` | Paused at tick 0 after a restart, with Winds on, Speed 3, the night look and one gust (a larger dot). Every section is where it was in the first shot. |
| `presets-3-scrubbed.png` | Scrubbed back to tick 60 of a longer run: the thumb is left of the middle and the tick reads 60 of the furthest. |
| `presets-4-preset-chosen.png` | The preset Windy night chosen: its name in the Presets menu, Delete enabled, tick 60, paused, the parameters as saved. |
| `presets-5-message-tags.png` | Two messages, each with a blue tag of the figure's state; the second's point chip ends with the tick it was made at. A notice is on the Presets notice line. |

The CLI, studio, history and reload assertions also need to pass. A skipped
voice test leaves that part unverified.

## Map screenshots

For each name, compare `<name>-live.png` (live SVG), `<name>-start.png`
(the preset `start`, live) and `<name>.png` (live again). Check the
same framing, features and labels across the three, with no timed toolbar.
Look closely at the coast ink, soft washes, paper, blur and text alignment.
Report missing art, hidden controls, blank swaps and console errors.

| Name | Port | Check |
| --- | --- | --- |
| `isles` | 5311 | Varrow Isles archipelago, The Teeth, Saltmouth and Gull Rock. |
| `riverfork` | 5312 | Three delta channels, Reedholm, Middlemere and Saltney, with the marsh and bay. |
| `pole-to-pole` | 5313 | Tall world map, both ends in frame, latitude labels and Air currents off. The snapshot uses a drawn control. |

`pole-to-pole-winds.png` should show **Pan & use**, Air currents checked,
wind arrows, Westerlies, Moist trade winds and Rain on the highlands.

To repeat an individual capture, use the printed **temporary** directory
as `COPIES`. For example, in one terminal run
`node bin/codapple.js serve "$COPIES/pole-to-pole" --agent external --port 5313`.
In the original shell run the following, then stop that server with Ctrl-C.

```sh
node bin/codapple.js dev shot http://localhost:5313/ --script test/e2e/moments.json --out "$CODAPPLE_SHOTS/pole-to-pole.png"
node bin/codapple.js dev shot http://localhost:5313/ --script test/e2e/winds.json --out "$CODAPPLE_SHOTS/pole-to-pole-winds.png"
```
