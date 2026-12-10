// Rebuilds the plugin folder many times in a row, so a test can run several at once
// the way parallel launches do. Usage: node build-plugin.mjs <db path> <rounds>
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

register({ tsconfig: fileURLToPath(new URL("../../tsconfig.json", import.meta.url)) });
const { buildPlugin } = await import("../../src/core/skills.ts");
const [dbPath, rounds] = process.argv.slice(2);
for (let i = 0; i < Number(rounds); i++) buildPlugin(dbPath, "1.0.0");
