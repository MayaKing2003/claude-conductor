import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunkOf, chunkOfEdit, chunksConflict, topLevelBlocks, WHOLE_FILE } from "../src/core";

const ts = `import { a } from "./a";
import {
  b,
  c,
} from "./b";

const LIMIT = 3;

/** Adds. */
export function add(x: number, y: number): number {
  return x + y;
}

export class Box {
  open(): void {
    log("open");
  }
}
main();

function main() {
  add(1, 2);
}
`;

describe("topLevelBlocks", () => {
  it("finds the import block and each declaration with its doc comment", () => {
    const blocks = topLevelBlocks(ts).map((b) => [b.name, b.start, b.end]);
    expect(blocks).toEqual([
      ["imports", 0, 4],
      ["decl:LIMIT", 6, 6],
      ["decl:add", 8, 11],
      ["decl:Box", 13, 17],
      ["decl:main", 20, 22],
    ]);
  });

  it("handles Python, Go and Rust", () => {
    const py =
      "import os\nfrom x import y\n\n@cache\ndef f():\n    return 1\n\nclass K:\n    def m(self):\n        pass\n";
    expect(topLevelBlocks(py).map((b) => b.name)).toEqual(["imports", "decl:f", "decl:K"]);
    expect(topLevelBlocks(py)[1]?.start).toBe(3); // the decorator belongs to f

    const go =
      'package main\n\nimport "fmt"\n\nfunc (s *Server) Close() error {\n\treturn nil\n}\n\nfunc (c Client) Close() {}\n\ntype Server struct{}\n';
    expect(topLevelBlocks(go).map((b) => b.name)).toEqual([
      "imports",
      "decl:Server.Close",
      "decl:Client.Close",
      "decl:Server",
    ]);

    const rs =
      "use std::io;\n\npub struct P {}\n\nimpl Display for P {\n    fn fmt() {}\n}\n\npub(crate) async fn run() {}\n";
    expect(topLevelBlocks(rs).map((b) => b.name)).toEqual([
      "imports",
      "decl:P",
      "decl:P",
      "decl:run",
    ]);
  });
});

describe("chunkOfEdit", () => {
  it("names the declaration an edit is inside", () => {
    expect(chunkOfEdit(ts, "return x + y;")).toBe("decl:add");
    expect(chunkOfEdit(ts, 'log("open");')).toBe("decl:Box");
    expect(chunkOfEdit(ts, "/** Adds. */\nexport function add")).toBe("decl:LIMIT,decl:add");
    expect(chunkOfEdit(ts, "export function add")).toBe("decl:add");
    expect(chunkOfEdit(ts, "  c,\n")).toBe("imports");
  });

  it("claims nothing for an edit the agent's editor will refuse", () => {
    expect(chunkOfEdit(ts, "add")).toBeNull(); // found more than once, no replace_all
    expect(chunkOfEdit(ts, "not in this file")).toBeNull();
  });

  it("falls back to the whole file when it can't be sure", () => {
    expect(chunkOfEdit(ts, "add", true)).toBe(WHOLE_FILE); // found more than once, replace_all
    expect(chunkOfEdit(ts, "return x + y;", true)).toBe(WHOLE_FILE); // replace_all
    expect(chunkOfEdit(ts, "}\n\nexport class Box")).toBe(WHOLE_FILE); // spans two
    expect(chunkOfEdit(ts, "main();")).toBe(WHOLE_FILE); // loose top-level code
    // the last line of Box touches main(); with no blank line between: git sees them as adjacent
    expect(chunkOfEdit(ts, '    log("open");\n  }\n}')).toBe(WHOLE_FILE);
  });

  it("treats one-line declarations packed together as one region", () => {
    const packed = "const a = 1;\nconst b = 2;\n";
    expect(chunkOfEdit(packed, "const a = 1;")).toBe(WHOLE_FILE);
    const spaced = "const a = 1;\n\nconst b = 2;\n";
    expect(chunkOfEdit(spaced, "const a = 1;")).toBe("decl:a,decl:b"); // its gap with b
    const three = "const a = 1;\n\nfunction f() {\n  return a;\n}\n\nconst b = 2;\n";
    expect(chunkOfEdit(three, "return a;")).toBe("decl:f");
  });

  it("an edit at a block's first or last line also claims the neighbour across the gap", () => {
    const two = "function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n";
    expect(chunkOfEdit(two, "return 1;")).toBe("decl:a");
    expect(chunkOfEdit(two, "  return 1;\n}")).toBe("decl:a,decl:b"); // a's last line
    expect(chunkOfEdit(two, "function b() {")).toBe("decl:a,decl:b"); // b's first line
    expect(chunkOfEdit(two, "function a() {")).toBe("decl:a"); // nothing above a
    expect(chunkOfEdit(ts, "export class Box {")).toBe("decl:Box,decl:add");
  });

  it("returns null when the text isn't in the file (the edit will fail; no lease needed)", () => {
    expect(chunkOfEdit(ts, "nope")).toBeNull();
    // quotes or line endings the agent's editor may normalise still count as found
    expect(chunkOfEdit(ts, "log(“open”);")).toBe(WHOLE_FILE);
    expect(chunkOfEdit(ts.replace(/\n/g, "\r\n"), "return x + y;\n}")).toBe("decl:Box,decl:add");
  });
});

describe("chunkOf", () => {
  it("uses the tool's edits", () => {
    expect(chunkOf("Edit", { old_string: "return x + y;" }, ts)).toBe("decl:add");
    expect(
      chunkOf(
        "MultiEdit",
        { edits: [{ old_string: "return x + y;" }, { old_string: "(x: number" }] },
        ts,
      ),
    ).toBe("decl:add");
    expect(chunkOf("Write", { content: "x" }, ts)).toBe(WHOLE_FILE);
    expect(chunkOf("Edit", { old_string: "return x + y;" }, undefined)).toBe(WHOLE_FILE);
    expect(chunkOf("Edit", { old_string: "nope" }, ts)).toBeNull();
    // a later edit may match text an earlier one wrote: only the first one decides "fails"
    expect(chunkOf("MultiEdit", { edits: [{ old_string: "nope" }] }, ts)).toBeNull();
    expect(
      chunkOf("MultiEdit", { edits: [{ old_string: "return x + y;" }, { old_string: "new" }] }, ts),
    ).toBe(WHOLE_FILE);
  });

  it("a MultiEdit over two blocks claims both", () => {
    expect(
      chunkOf(
        "MultiEdit",
        { edits: [{ old_string: "return x + y;" }, { old_string: "add(1, 2);" }] },
        ts,
      ),
    ).toBe("decl:add,decl:main");
  });
});

describe("chunksConflict", () => {
  it("conflicts on the same chunk or the whole file", () => {
    expect(chunksConflict("decl:a", "decl:b")).toBe(false);
    expect(chunksConflict("decl:a", "decl:a")).toBe(true);
    expect(chunksConflict("decl:a", "*")).toBe(true);
    expect(chunksConflict("*", "imports")).toBe(true);
    expect(chunksConflict("imports", "decl:a")).toBe(false);
    expect(chunksConflict("decl:a,decl:b", "decl:b")).toBe(true);
    expect(chunksConflict("decl:a,decl:b", "decl:b,decl:c")).toBe(true);
    expect(chunksConflict("decl:a,decl:b", "decl:c")).toBe(false);
  });
});

describe("edits in different chunks merge cleanly in git", () => {
  const py = `import os
from x import y

LIMIT = 3


@cache
def f(a):
    total = a
    return total


class K:
    def m(self):
        pass
`;

  /**
   * Edits of every block: one inside it, one growing it at both ends, and new code added
   * in the gap after it (through its last lines) or before it (through its first line).
   */
  function editsOf(text: string): { chunk: string; old: string; new: string }[] {
    const lines = text.split("\n");
    const out: { chunk: string; old: string; new: string }[] = [];
    for (const b of topLevelBlocks(text)) {
      const body = lines.slice(b.start, b.end + 1).join("\n");
      const mid = lines[Math.floor((b.start + b.end) / 2)] as string;
      const tail = lines.slice(Math.max(b.start, b.end - 1), b.end + 1).join("\n");
      const head = lines[b.start] as string;
      const added = `added_${b.name.replace(/\W/g, "_")}`;
      for (const [old, next] of [
        [body, `${b.name === "imports" ? "import q;" : "// before"}\n${body}\n// after`],
        [mid, `${mid} // changed`],
        [tail, `${tail}\n\nfunction ${added}_after() {}`],
        [head, `function ${added}_before() {}\n\n${head}`],
      ] as const) {
        const chunk = chunkOfEdit(text, old);
        if (chunk && chunk !== WHOLE_FILE) out.push({ chunk, old, new: next });
      }
    }
    return out;
  }

  for (const [lang, text] of [
    ["typescript", ts],
    ["python", py],
  ] as const) {
    it(lang, () => {
      const dir = mkdtempSync(join(tmpdir(), "tandem-merge-"));
      try {
        const edits = editsOf(text);
        expect(new Set(edits.map((e) => e.chunk)).size).toBeGreaterThanOrEqual(4);
        let pairs = 0;
        for (const [i, x] of edits.entries()) {
          for (const y of edits.slice(i + 1)) {
            if (chunksConflict(x.chunk, y.chunk)) continue;
            writeFileSync(join(dir, "base"), text);
            writeFileSync(join(dir, "ours"), text.replace(x.old, x.new));
            writeFileSync(join(dir, "theirs"), text.replace(y.old, y.new));
            const r = spawnSync("git", ["merge-file", "-p", "ours", "base", "theirs"], {
              cwd: dir,
              encoding: "utf8",
            });
            expect(r.status, `${x.chunk} + ${y.chunk}:\n${r.stdout}`).toBe(0);
            expect(r.stdout).toContain(x.new);
            expect(r.stdout).toContain(y.new);
            pairs++;
          }
        }
        expect(pairs).toBeGreaterThan(10);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
