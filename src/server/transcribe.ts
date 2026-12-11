// The high-quality pass of voice input. The page shows the browser's live
// transcript while the person talks and points; when they finish, it uploads
// the recording here, and this transcript (with each word's time) replaces the
// live one, so the marks can be set between the right words. Local, after
// ffmpeg makes the recording 16 kHz mono WAV:
//
// - Parakeet (NVIDIA's parakeet-tdt-0.6b-v2, English, through parakeet-mlx on
//   Apple silicon): `uv tool install parakeet-mlx`. CODAPPLE_PARAKEET_MODEL
//   names another Hugging Face model.
// - whisper.cpp's whisper-cli with an English model. CODAPPLE_WHISPER_MODEL
//   names another model file.
//
// CODAPPLE_STT=parakeet or whisper picks one; by default Parakeet when it is
// installed, whisper when it is not or when Parakeet fails.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { TranscribeResult, Word } from "../shared/protocol.js";
import { localDir } from "../node/work.js";
import type { Logger } from "./log.js";

const run = promisify(execFile);

export const DEFAULT_MODEL = join(homedir(), ".cache/whisper/ggml-small.en.bin");
export const DEFAULT_PARAKEET_MODEL = "mlx-community/parakeet-tdt-0.6b-v2";

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mp4": "m4a", "audio/aiff": "aiff" };

type WhisperJson = { transcription: { offsets: { from: number; to: number }; text: string }[] };

/** whisper-cli's per-word JSON as words: blank pieces dropped, text trimmed. */
export function wordsOf(json: WhisperJson): Word[] {
  return json.transcription.map((s) => ({ text: s.text.trim(), start: s.offsets.from, end: s.offsets.to })).filter((w) => w.text !== "");
}

type ParakeetToken = { text: string; start: number; end: number };
type ParakeetJson = { sentences: { tokens: ParakeetToken[] }[] };

/** parakeet-mlx's JSON as words: its tokens are word pieces, and a piece that starts with a space starts a word. Seconds become ms. */
export function parakeetWords(json: ParakeetJson): Word[] {
  const words: Word[] = [];
  for (const t of json.sentences.flatMap((s) => s.tokens)) {
    const last = words.at(-1);
    if (last === undefined || /^\s/.test(t.text)) words.push({ text: t.text.trim(), start: Math.round(t.start * 1000), end: Math.round(t.end * 1000) });
    else words[words.length - 1] = { ...last, text: last.text + t.text, end: Math.round(t.end * 1000) };
  }
  return words.filter((w) => w.text !== "");
}

/** Where parakeet-mlx is, if installed (uv puts tools in ~/.local/bin, which a server's PATH may lack). */
function parakeetBin(): string | null {
  for (const dir of [...(process.env["PATH"] ?? "").split(":"), join(homedir(), ".local/bin")]) {
    const bin = join(dir, "parakeet-mlx");
    if (dir !== "" && existsSync(bin)) return bin;
  }
  return null;
}

type Engine = { name: string; words: (wav: string, out: string) => Promise<Word[]> };

function engines(log: Logger): Engine[] {
  const choice = process.env["CODAPPLE_STT"];
  const list: Engine[] = [];
  const bin = parakeetBin();
  if (bin !== null && choice !== "whisper") {
    const model = process.env["CODAPPLE_PARAKEET_MODEL"] ?? DEFAULT_PARAKEET_MODEL;
    list.push({
      name: model.split("/").at(-1)!,
      words: async (wav, out) => {
        await run(bin, [wav, "--model", model, "--output-format", "json", "--output-dir", dirname(out), "--output-template", basename(out)]);
        return parakeetWords(JSON.parse(readFileSync(`${out}.json`, "utf8")) as ParakeetJson);
      },
    });
  } else if (choice === "parakeet") log.warn("transcribe.no-parakeet", { hint: "uv tool install parakeet-mlx" });
  const model = process.env["CODAPPLE_WHISPER_MODEL"] ?? DEFAULT_MODEL;
  if (choice !== "parakeet" && existsSync(model)) {
    list.push({
      name: "whisper.cpp",
      words: async (wav, out) => {
        await run("whisper-cli", ["-m", model, "-f", wav, "-oj", "-of", out, "--max-len", "1", "--split-on-word", "-np"]);
        return wordsOf(JSON.parse(readFileSync(`${out}.json`, "utf8")) as WhisperJson);
      },
    });
  } else if (choice !== "parakeet") log.warn("transcribe.no-model", { model });
  return list;
}

/** Save the recording as an asset and transcribe it. Without a model it returns no words and stt "none". */
export async function transcribe(dir: string, audio: Buffer, type: string, log: Logger): Promise<TranscribeResult> {
  const ext = EXT[type.split(";")[0]!.trim()] ?? "webm";
  const name = `audio-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
  const asset = join("assets", name);
  writeFileSync(join(dir, asset), audio);
  const tmp = localDir(dir, "tmp");
  const wav = join(tmp, `${name}.wav`);
  try {
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", join(dir, asset), "-ar", "16000", "-ac", "1", wav]);
  } catch (error) {
    log.error("transcribe.failed", { asset, step: "ffmpeg", message: error instanceof Error ? error.message : String(error) });
    return { text: "", words: [], stt: "none", audio: asset };
  }
  for (const engine of engines(log)) {
    const started = Date.now();
    try {
      const words = await engine.words(wav, join(tmp, `${name}.${engine.name}`));
      const text = words.map((w) => w.text).join(" ");
      log.info("transcribe.done", { asset, stt: engine.name, words: words.length, ms: Date.now() - started });
      return { text, words, stt: engine.name, audio: asset };
    } catch (error) {
      log.error("transcribe.failed", { asset, stt: engine.name, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { text: "", words: [], stt: "none", audio: asset };
}
