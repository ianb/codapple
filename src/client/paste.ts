import { at } from "./base.js";
import type { Dispatch } from "./tea.js";
import type { Msg } from "./app/model.js";
import type { Mark } from "../shared/journal.js";

// Keep binary data out of replay logs and sessionStorage. The upload is
// staged locally, outside the drawing's versioned assets, until Send.
const pending = new Map<string, { url: string; ready: Promise<void> }>();
export function preview(src: string): string {
  return pending.get(src)?.url ?? at("/" + src);
}

export function paste(file: File, dispatch: Dispatch<Msg>): void {
  const ext = new Map([["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"]]).get(file.type);
  if (!ext || file.size > 16 * 1024 * 1024) {
    dispatch({ type: "toast", text: "Paste a PNG, JPEG or WebP up to 16 MB." });
    return;
  }
  const name = "paste-" + crypto.randomUUID() + "." + ext;
  const src = "assets/" + name;
  const url = URL.createObjectURL(file);
  const ready = fetch(at("/api/paste/" + name), { method: "POST", body: file }).then(res => {
    if (!res.ok) throw new Error("Paste failed");
  }).catch(() => {
    dispatch({ type: "toast", text: "Image upload failed. Remove the mark and paste again." });
  }).finally(() => {
    pending.delete(src);
    // Existing previews can still be open. Refresh them from disk.
    dispatch({ type: "pasteReady" });
    requestAnimationFrame(() => URL.revokeObjectURL(url));
  });
  pending.set(src, { url, ready });
  dispatch({ type: "pasteImage", src, t: performance.now() });
}

export async function uploaded(marks: readonly Mark[]): Promise<void> {
  await Promise.all(marks.map(({ shape }) => shape.kind === "image" ? pending.get(shape.src)?.ready : undefined));
}
