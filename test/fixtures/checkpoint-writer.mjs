#!/usr/bin/env node
// Saves checkpoints for task $TASK in $DB as fast as it can, printing each id once its
// transaction has committed, until it is killed. Used by the forced-kill durability test.
import { fileURLToPath } from "node:url";

const { register } = await import("tsx/esm/api");
register({ tsconfig: fileURLToPath(new URL("../../tsconfig.json", import.meta.url)) });
const { openDb, saveCheckpoint } = await import("../../src/core/index.ts");

const db = openDb(process.env.DB);
const taskId = Number(process.env.TASK);
for (let i = 0; ; i++) {
  const cp = saveCheckpoint(db, {
    taskId,
    completed: [`step ${i}`],
    nextSteps: [`step ${i + 1}`],
    files: ["src/app.ts"],
  });
  process.stdout.write(`${cp.id}\n`);
}
