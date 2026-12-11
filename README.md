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
