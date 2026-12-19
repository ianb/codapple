// Bundling: the page's own code (src/client, with preact and dapple's browser
// runtime) and the work's figure. The page bundle is built in memory; in dev
// mode esbuild watches its sources and each rebuild tells open pages to
// reload. The figure is bundled with dapple's own bundler, which resolves the
// imports a figure may make.
import { context } from "esbuild";
import type { BuildContext, Plugin } from "esbuild";
import { createHash } from "node:crypto";
import { tsImport } from "tsx/esm/api";
import { existsSync, statSync } from "node:fs";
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

export type FigureBuild = { ok: true; code: string } | { ok: false; error: string };

// The resolver captures Dapple's allowed helper imports at module load.
// An editor can outlive changes to the linked checkout. A cache-busting
// query on bundle.ts alone would still reuse its old transitive imports.
export function drawingResolver(bundleUrl: string) {
  const resolverFiles = ["bundle.ts", "../core/helper-modules.ts", "../headless/sketch-imports.ts"].map(path => new URL(path, bundleUrl));
  function resolverStamp(): string {
    return JSON.stringify(resolverFiles.map(file => {
      const stat = statSync(file, { throwIfNoEntry: false });
      return [stat?.ino, stat?.ctimeMs, stat?.size];
    }));
  }

  function loader<T>(url: string) {
    let cached: { stamp: string; module: Promise<T> } | undefined;
    return async () => {
      const stamp = resolverStamp();
      if (!cached || cached.stamp !== stamp) cached = { stamp, module: tsImport(url, import.meta.url) };
      const current = cached;
      try { return await current.module; }
      catch (error) {
        if (cached === current) cached = undefined;
        throw error;
      }
    };
  }
  const resolver = loader<typeof import("@ianb/dapple/bundle")>(bundleUrl);
  const headless = loader<typeof import("@ianb/dapple/headless")>(import.meta.resolve("@ianb/dapple/headless"));
  return { resolverStamp, resolver, headless };
}

const { resolverStamp, resolver, headless } = drawingResolver(import.meta.resolve("@ianb/dapple/bundle"));
export { resolverStamp, headless };

/** Bundle the work's figure for the page (dapple's bundler: only the imports a figure may make). */
export async function buildFigure(entry: string): Promise<FigureBuild> {
  if (!existsSync(entry)) return { ok: false, error: `no figure at ${entry}` };
  try {
    const { bundleEntry } = await resolver();
    return { ok: true, code: await bundleEntry(entry, { names: true }) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
