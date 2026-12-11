#!/usr/bin/env node
// codapple <command> …: registers tsx and runs the CLI from source (src/cli.ts).
const { register } = await import("tsx/esm/api");
register();
await import(new URL("../src/cli/entry.ts", import.meta.url).href);
