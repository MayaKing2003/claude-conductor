#!/usr/bin/env node
// Stand-in for `gh` in tests: logs each call (args + stdin) to $FAKE_GH_LOG as JSON lines
// and prints canned output.
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
let stdin = "";
try {
  stdin = args.includes("-") ? readFileSync(0, "utf8") : "";
} catch {}
appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ args, stdin })}\n`);
const [a, b] = args;
if (a === "issue" && b === "list") process.stdout.write(process.env.FAKE_GH_ISSUES ?? "[]");
else if (a === "issue" && b === "comment") process.stdout.write(`${args[2]}#issuecomment-1\n`);
else if (a === "pr" && b === "create") process.stdout.write("https://github.com/o/r/pull/9\n");
