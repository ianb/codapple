// Builds the site's title from src/site/title: site/title.js (the figure and
// dapple's browser runtime, one module) and site/title.png (the finished word,
// shown until the figure has drawn and wherever WebGPU is missing).
// `codapple dev site-title`. The still needs a GPU adapter.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(new URL("../../", import.meta.url).pathname);
const FIGURE = join(ROOT, "src/site/title");

export async function buildSiteTitle(): Promise<string[]> {
  // The package exports no package.json: its root is two folders above its bundler (src/browser/bundle.ts).
  const dapple = resolve(dirname(createRequire(import.meta.url).resolve("@ianb/dapple/bundle")), "../..");
  const cli = (args: string[]): void => void execFileSync("sh", ["src/headless/with-gpu.sh", "node", "--import", "tsx", "src/headless/cli/main.ts", ...args], { cwd: dapple, stdio: ["ignore", "inherit", "inherit"] });
  cli(["manifest", FIGURE]);
  const { bundleEntry } = await import("@ianb/dapple/bundle");
  const js = join(ROOT, "site/title.js");
  writeFileSync(js, `/* Includes dapple (MIT License, Copyright (c) 2026 Ian Bicking): https://github.com/ianb/dapple */\n${await bundleEntry(join(ROOT, "src/site/title-mount.ts"))}`);
  const run = mkdtempSync(join(tmpdir(), "codapple-title-"));
  const png = join(ROOT, "site/title.png");
  try {
    cli(["run", FIGURE, "--moment", "done", "--every", "0", "--ratio", "2", "--out", run]);
    const still = readdirSync(run).filter((f) => f.endsWith(".png")).sort().at(-1);
    if (still === undefined) throw new Error("the title's run wrote no image");
    copyFileSync(join(run, still), png);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
  return [js, png].map((f) => `${f}: ${statSync(f).size} bytes`);
}
