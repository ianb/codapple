// Where this page's work is served: "/" for a work on its own, "/d/<name>/" in a
// studio. The model speaks in paths from the work's root ("/api/message");
// this turns them into URLs under the page's own folder.
export function at(path: string): string {
  return new URL(path.replace(/^\//, ""), new URL(".", location.href)).pathname;
}
