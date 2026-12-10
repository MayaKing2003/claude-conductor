// Opening files in $EDITOR: editor flags still work, odd file paths stay one argument.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runEditor } from "../src/cli/editor";
import { shQuote } from "../src/core";
import { tempRepo } from "./helpers";

let repo: ReturnType<typeof tempRepo>;
beforeEach(() => {
  repo = tempRepo();
});
afterEach(() => repo.cleanup());

it("passes the editor's own flags and quotes a path with spaces and shell characters", () => {
  const out = join(repo.root, "argv.json");
  const fake = join(repo.root, "fake-editor.mjs");
  writeFileSync(
    fake,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  const pwned = join(repo.root, "pwned");
  const file = `${repo.root}/my skills; touch ${pwned}; /it's $HOME.md`;
  const status = runEditor(`${shQuote(process.execPath)} ${shQuote(fake)} -w`, file);
  expect(status).toBe(0);
  expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(["-w", file]);
  expect(existsSync(pwned)).toBe(false);
});
