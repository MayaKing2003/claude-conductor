#!/usr/bin/env node
// Stand-in for `claude` in tests. Records its argv/env/cwd to $FAKE_OUT, then either exits
// with $FAKE_EXIT or stays alive until killed.
import { writeFileSync } from "node:fs";

const tamEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => k.startsWith("TAM_")),
);
writeFileSync(
  process.env.FAKE_OUT,
  JSON.stringify({ argv: process.argv.slice(2), env: tamEnv, cwd: process.cwd() }),
);
if (process.env.FAKE_EXIT !== undefined) process.exit(Number(process.env.FAKE_EXIT));
setInterval(() => {}, 1 << 30);
