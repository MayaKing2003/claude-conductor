#!/usr/bin/env node
// Entry point for the `tam` CLI. Runs the TypeScript sources directly via tsx (no build step).
import { register } from "tsx/esm/api";

register();
const { main } = await import("../src/cli/index.ts");
await main(process.argv);
