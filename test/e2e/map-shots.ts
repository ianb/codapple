// Run separately from test:e2e. The three source works live outside this repo.
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { dev } from "../../src/cli/dev.js";
import { migrate } from "../../src/node/migrate.js";
import { serve } from "../../src/server/main.js";

const maps = resolve(process.argv[2] ?? "../drawings/maps");
const copies = mkdtempSync(join(tmpdir(), "codapple-maps-"));
const out = resolve(process.env.CODAPPLE_SHOTS ?? "out/shots");
console.log("Temporary works:", copies);
for (const [name, port] of [["isles", 5311], ["riverfork", 5312], ["pole-to-pole", 5313]] as const) {
  const work = join(copies, name);
  cpSync(join(maps, name), work, {
    recursive: true, filter: path => ![".git", ".codapple"].includes(basename(path)),
  });
  const result = await migrate(work, true);
  if (!result.ok) throw new Error(result.report);
  const server = await serve({ work, port, agent: "external", dev: false, quiet: true });
  try {
    const shot = (script: string, file: string) => dev([
      "shot", server.url, "--script", join(import.meta.dirname, script), "--out", join(out, file),
    ]);
    await shot("moments.json", name + ".png");
    if (name === "pole-to-pole") await shot("winds.json", name + "-winds.png");
  } finally {
    await server.close();
  }
}
