#!/usr/bin/env node
// Entry point for the `tam` CLI. Runs the TypeScript sources directly via tsx (no build step).
// The tsconfig is passed explicitly: tam runs from other repositories' directories, where
// tsx would otherwise not find it (and fall back to the classic JSX transform).
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

register({ tsconfig: fileURLToPath(new URL("../tsconfig.json", import.meta.url)) });
const { main } = await import("../src/cli/index.ts");
await main(process.argv);
