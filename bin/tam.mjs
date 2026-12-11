#!/usr/bin/env node
// Entry point for the `tandem` CLI. Runs the TypeScript sources directly via tsx (no build step).
// The tsconfig is passed explicitly: tandem runs from other repositories' directories, where
// tsx would otherwise not find it (and fall back to the classic JSX transform).
import { fileURLToPath } from "node:url";

// checked before tsx loads: on an old Node it fails with a screen of minified code instead
const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
  console.error(
    `tandem needs Node 22 or newer; this is Node ${process.versions.node} (${process.execPath}).\nInstall a newer one (https://nodejs.org, or \`nvm install 22\`), then reinstall tandem with it.`,
  );
  process.exit(1);
}

const { register } = await import("tsx/esm/api");
register({ tsconfig: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) });
const { main } = await import("../src/cli/index.ts");
await main(process.argv);
