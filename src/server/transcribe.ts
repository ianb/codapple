// The high-quality pass of voice input. The page shows the browser's live
// transcript while the person talks and points; when they finish, it uploads
// the recording here, and this transcript (with each word's time) replaces the
// live one, so the marks can be set between the right words. Local:
// whisper.cpp's whisper-cli with an English model, after ffmpeg makes the
// recording 16 kHz mono WAV. CODAPPLE_WHISPER_MODEL names another model.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TranscribeResult, Word } from "../shared/protocol.js";
import { localDir } from "../node/work.js";
import type { Logger } from "./log.js";

const run = promisify(execFile);

export const DEFAULT_MODEL = join(homedir(), ".cache/whisper/ggml-small.en.bin");

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav", "audio/mp4": "m4a", "audio/aiff": "aiff" };

type WhisperJson = { transcription: { offsets: { from: number; to: number }; text: string }[] };

/** whisper-cli's per-word JSON as words: blank pieces dropped, text trimmed. */
export function wordsOf(json: WhisperJson): Word[] {
  return json.transcription.map((s) => ({ text: s.text.trim(), start: s.offsets.from, end: s.offsets.to })).filter((w) => w.text !== "");
}

/** Save the recording as an asset and transcribe it. Without a model it returns no words and stt "none". */
export async function transcribe(dir: string, audio: Buffer, type: string, log: Logger): Promise<TranscribeResult> {
  const ext = EXT[type.split(";")[0]!.trim()] ?? "webm";
  const name = `audio-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
  const asset = join("assets", name);
  writeFileSync(join(dir, asset), audio);
  const model = process.env["CODAPPLE_WHISPER_MODEL"] ?? DEFAULT_MODEL;
  if (!existsSync(model)) {
    log.warn("transcribe.no-model", { model });
    return { text: "", words: [], stt: "none", audio: asset };
  }
  const tmp = localDir(dir, "tmp");
  const wav = join(tmp, `${name}.wav`);
  const out = join(tmp, name);
  const started = Date.now();
  try {
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", join(dir, asset), "-ar", "16000", "-ac", "1", wav]);
    await run("whisper-cli", ["-m", model, "-f", wav, "-oj", "-of", out, "--max-len", "1", "--split-on-word", "-np"]);
    const words = wordsOf(JSON.parse(readFileSync(`${out}.json`, "utf8")) as WhisperJson);
    const text = words.map((w) => w.text).join(" ");
    log.info("transcribe.done", { asset, words: words.length, ms: Date.now() - started });
    return { text, words, stt: "whisper.cpp", audio: asset };
  } catch (error) {
    log.error("transcribe.failed", { asset, message: error instanceof Error ? error.message : String(error) });
    return { text: "", words: [], stt: "none", audio: asset };
  }
}
