// Bundling: the page's own code (src/client, with preact and dapple's browser
// runtime) and the work's sketch. The page bundle is built in memory; in dev
// mode esbuild watches its sources and each rebuild tells open pages to
// reload. The sketch is bundled with dapple's own bundler, which resolves the
// imports a sketch may make.
import { context } from "esbuild";
import type { BuildContext, Plugin } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLIENT_ENTRY = fileURLToPath(new URL("../client/main.tsx", import.meta.url));
const STUDIO_ENTRY = fileURLToPath(new URL("../client/studio.tsx", import.meta.url));

// dapple's browser source writes NodeNext `.js` specifiers for `.ts` files.
const tsFromJs: Plugin = {
  name: "ts-from-js",
  setup(b) {
    b.onResolve({ filter: /\.js$/ }, (args) => {
      if (!args.path.startsWith(".")) return null;
      for (const ext of [".ts", ".tsx"]) {
        const candidate = resolve(args.resolveDir, args.path).replace(/\.js$/u, ext);
        if (existsSync(candidate)) return { path: candidate };
      }
      return null;
    });
  },
};

export type ClientBundle = {
  output: (name: string) => string | undefined;
  build: () => string;
  errors: () => string[];
  dispose: () => Promise<void>;
};

export async function clientBundler(opts: { watch: boolean; onBuild: (build: string, errors: string[]) => void }): Promise<ClientBundle> {
  let outputs = new Map<string, string>();
  let build = "";
  let errors: string[] = [];
  let first: (() => void) | undefined;
  const ready = new Promise<void>((r) => (first = r));
  const report: Plugin = {
    name: "report",
    setup(b) {
      b.onEnd((result) => {
        errors = result.errors.map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ""}${e.text}`);
        if (errors.length === 0 && result.outputFiles !== undefined) {
          outputs = new Map(result.outputFiles.map((f) => [basename(f.path).replace(/^main\./, "app."), f.text]));
          build = createHash("sha256")
            .update([...outputs.values()].join("\0"))
            .digest("hex")
            .slice(0, 12);
        }
        opts.onBuild(build, errors);
        first?.();
        first = undefined;
      });
    },
  };
  const ctx: BuildContext = await context({
    // The drawing's page (served as app.js and app.css) and the studio's front page.
    entryPoints: { main: CLIENT_ENTRY, studio: STUDIO_ENTRY },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    outdir: "/codapple-out",
    write: false,
    sourcemap: "inline",
    jsx: "automatic",
    jsxImportSource: "preact",
    loader: { ".woff2": "dataurl" },
    plugins: [tsFromJs, report],
    logLevel: "silent",
  });
  if (opts.watch) await ctx.watch();
  else await ctx.rebuild();
  await ready;
  return {
    output: (name) => outputs.get(name),
    build: () => build,
    errors: () => errors,
    dispose: () => ctx.dispose(),
  };
}

export type SketchBuild = { ok: true; code: string } | { ok: false; error: string };

/** Bundle the work's sketch for the page (dapple's bundler: only the imports a sketch may make). */
export async function buildSketch(entry: string): Promise<SketchBuild> {
  if (!existsSync(entry)) return { ok: false, error: `no sketch at ${entry}` };
  try {
    const { bundleEntry } = await import("@ianb/dapple/bundle");
    return { ok: true, code: await bundleEntry(entry, { names: true }) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
