// Where this page's work is served: "/" for a work on its own, "/d/<name>/" in a
// studio. The model speaks in paths from the work's root ("/api/message");
// this turns them into URLs under the page's own folder.
export function at(path: string): string {
  return new URL(path.replace(/^\//, ""), new URL(".", location.href)).pathname;
}

// A tab has one agent. Repeated status updates must not restart its spinner.
const frames = ["🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘"];
let timer: number | undefined;
let currentTitle: string | undefined;

export function networkWait(since: number): string {
  return "Agent reconnecting since " + new Date(since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function setTabTitle(title: string, running: boolean, networkSince?: number): void {
  if (networkSince !== undefined) {
    title = "⚠ Agent reconnecting · " + title;
    running = false;
  }
  if (currentTitle === title && running === (timer !== undefined)) return;
  currentTitle = title;
  window.clearInterval(timer);
  timer = undefined;
  const label = `${title} · codapple`;
  if (!running) {
    document.title = label;
    return;
  }
  let frame = 0;
  const tick = () => {
    document.title = `${frames[frame]} ${label}`;
    frame = (frame + 1) % frames.length;
  };
  tick();
  timer = window.setInterval(tick, 300);
}
