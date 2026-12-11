// Voice: one microphone feeds the browser's speech recognizer (live text,
// shown while the person talks and points) and a recorder (the audio the
// server transcribes properly when they stop). Effects drive it; it answers
// with msgs. Without speech recognition (a headless browser, Firefox) the live
// text stays empty and the server's transcript does the work.
import type { Dispatch } from "./tea.js";
import type { Msg } from "./app/model.js";

type Recognizer = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export type Voice = {
  start: () => void;
  stop: () => void;
  cancel: () => void;
  /** The last finished recording, for upload. */
  take: () => Blob | null;
  /** Resolves when the recorder has handed over its last chunk. */
  whenStopped: () => Promise<void>;
};

export function makeVoice(dispatch: Dispatch<Msg>): Voice {
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];
  let recognizer: Recognizer | null = null;
  let finished: Blob | null = null;
  let stopped: Promise<void> = Promise.resolve();
  let wanted = false;
  let finalText = "";

  const Ctor = (window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => Recognizer }).webkitSpeechRecognition;

  const listen = (): void => {
    if (Ctor === undefined) return;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "en-US";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText = `${finalText} ${res[0].transcript}`.trim();
        else interim += res[0].transcript;
      }
      dispatch({ type: "voiceLive", final: finalText, interim: interim.trim() });
    };
    r.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") console.warn(`speech recognition: ${e.error}`);
    };
    // Chrome ends recognition after a silence; keep it going while recording.
    r.onend = () => {
      if (wanted) listen();
    };
    recognizer = r;
    try {
      r.start();
    } catch (error) {
      console.warn(`speech recognition did not start: ${String(error)}`);
    }
  };

  const release = (): void => {
    wanted = false;
    recognizer?.abort();
    recognizer = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };

  return {
    start: () => {
      finished = null;
      finalText = "";
      chunks = [];
      wanted = true;
      void navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((s) => {
          if (!wanted) {
            for (const t of s.getTracks()) t.stop();
            return;
          }
          stream = s;
          const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "";
          const rec = new MediaRecorder(s, type === "" ? {} : { mimeType: type });
          rec.ondataavailable = (e) => {
            if (e.data.size > 0) chunks.push(e.data);
          };
          stopped = new Promise((done) => {
            rec.onstop = () => {
              finished = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
              console.log(`voice: stopped, ${finished.size} bytes`);
              done();
            };
          });
          rec.onstart = () => dispatch({ type: "voiceStarted", t: performance.now() });
          rec.start(1000);
          recorder = rec;
          console.log(`voice: recording (${rec.mimeType || "default type"}); speech recognition ${Ctor === undefined ? "unavailable" : "on"}`);
          listen();
        })
        .catch((error: unknown) => dispatch({ type: "voiceError", message: error instanceof Error ? error.message : String(error) }));
    },
    stop: () => {
      recorder?.stop();
      recorder = null;
      release();
    },
    cancel: () => {
      recorder?.stop();
      recorder = null;
      release();
      chunks = [];
      finished = null;
    },
    take: () => finished,
    whenStopped: () => stopped,
  };
}
