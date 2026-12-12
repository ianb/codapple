// Which Chrome codapple drives: for SVG renders, and the development tools.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Chrome for Testing (as agent-browser installs it), else Google Chrome; CODAPPLE_CHROME names another. */
export function findChrome(): string {
  const named = process.env["CODAPPLE_CHROME"];
  if (named !== undefined && named !== "") return named;
  const dir = join(homedir(), ".agent-browser/browsers");
  const testing = existsSync(dir)
    ? readdirSync(dir)
        .filter((d) => d.startsWith("chrome-"))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((d) => join(dir, d, "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"))
        .find((p) => existsSync(p))
    : undefined;
  const found = testing ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p));
  if (found === undefined) throw new Error("no Chrome found; set CODAPPLE_CHROME");
  return found;
}

