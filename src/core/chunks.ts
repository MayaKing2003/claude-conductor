// Which part of a file an edit touches, so two subtasks can change the same file at once
// when their edits can't collide in git. A chunk is a top-level declaration
// (`decl:<name>`), the leading import block (`imports`), or the whole file (`*`).
//
// Git conflicts only when changes overlap or touch (adjacent lines, two insertions at the
// same spot), so edits inside different top-level blocks separated by a blank line merge
// cleanly. Blocks are found by indentation and declaration keywords, not a parser: it
// works across languages, and anything it can't place falls back to the whole file.

export const WHOLE_FILE = "*";

const DECLARATIONS = [
  // JavaScript / TypeScript
  /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var|namespace|module)\s+([A-Za-z_$][\w$]*)/,
  // Python, Ruby
  /^(?:async\s+)?(?:def|class|module)\s+([A-Za-z_][\w:.?!]*)/,
  // Go (methods keep their receiver type, so T.Close and U.Close differ)
  /^func\s+\(\s*\w*\s*\*?(\w+)[^)]*\)\s*([A-Za-z_]\w*)/,
  /^(?:func|type|var|const)\s+([A-Za-z_]\w*)/,
  // Rust
  /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|mod|type|const|static|union)\s+([A-Za-z_]\w*)/,
  /^impl(?:<[^>]*>)?\s+(?:[\w:<>, ]+\s+for\s+)?([A-Za-z_][\w:]*)/,
  // Java, C#, Kotlin, Swift, C++ type declarations
  /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial|open|data)\s+)*(?:class|interface|enum|record|struct|object|protocol|extension)\s+([A-Za-z_]\w*)/,
  // top-level assignments (Python constants, `NAME: type = ...`)
  /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/,
];

const IMPORT_START =
  /^(?:import\b|from\s+\S+\s+import\b|export\s+(?:\*|\{[^}]*\}|type\s+\{[^}]*\})\s+from\b|(?:const|let|var)\s+\S+\s*=\s*require\(|use\s+[\w:{]|#include\b|require\b|package\s+\w)/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*|#(?!include)|@|"""|'''|--)/;
const CLOSER = /^(?:[}\])]|end\b)/;

/** The declaration name a column-0 line opens, if it opens one. */
export function declarationName(line: string): string | undefined {
  for (const re of DECLARATIONS) {
    const m = re.exec(line);
    if (m) return m.slice(1).filter(Boolean).join(".");
  }
  return undefined;
}

interface Block {
  name: string;
  start: number;
  end: number;
}

const blank = (l: string | undefined) => l === undefined || l.trim() === "";
const atColumn0 = (l: string) => l.length > 0 && !/^\s/.test(l);

/** Count of unclosed ( { [ on a line, ignoring strings roughly. */
const openBrackets = (l: string) =>
  (l.replace(/(["'`]).*?\1/g, "").match(/[({[]/g)?.length ?? 0) -
  (l.replace(/(["'`]).*?\1/g, "").match(/[)}\]]/g)?.length ?? 0);

/** The file's top-level blocks, in order: the import block and each declaration. */
export function topLevelBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let i = 0;
  // the import block: from the first import to the last, through multi-line imports
  let importStart = -1;
  let importEnd = -1;
  while (i < lines.length) {
    const l = lines[i] as string;
    if (blank(l) || COMMENT.test(l) || /^["']use strict["']/.test(l) || l.startsWith("#!")) {
      i++;
      continue;
    }
    if (!IMPORT_START.test(l)) break;
    if (importStart === -1) importStart = i;
    let depth = openBrackets(l);
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      depth += openBrackets(lines[i] as string);
    }
    importEnd = i;
    i++;
  }
  if (importStart !== -1) blocks.push({ name: "imports", start: importStart, end: importEnd });

  // declarations start at column 0; doc comments and decorators right above belong to them
  const starts: { name: string; start: number }[] = [];
  const stops: number[] = []; // lines where a block must end: a new block or loose top-level code
  for (; i < lines.length; i++) {
    const l = lines[i] as string;
    if (!atColumn0(l) || COMMENT.test(l) || CLOSER.test(l)) continue;
    const name = declarationName(l);
    if (!name) {
      stops.push(i); // top-level code that isn't a declaration belongs to no block
      continue;
    }
    let start = i;
    while (start > 0 && !blank(lines[start - 1]) && COMMENT.test(lines[start - 1] as string)) {
      start--;
    }
    starts.push({ name: `decl:${name}`, start });
    stops.push(start);
  }
  for (const s of starts) {
    const next = stops.find((x) => x > s.start) ?? lines.length;
    let end = next - 1;
    while (end > s.start && blank(lines[end])) end--;
    blocks.push({ name: s.name, start: s.start, end });
  }
  return blocks;
}

/** The chunk an edit of `oldText` (found in `text`) falls in. */
export function chunkOfEdit(text: string, oldText: string, replaceAll = false): string {
  if (!oldText || replaceAll) return WHOLE_FILE;
  const at = text.indexOf(oldText);
  if (at === -1 || text.indexOf(oldText, at + 1) !== -1) return WHOLE_FILE;
  const first = text.slice(0, at).split("\n").length - 1;
  const last = first + oldText.replace(/\n$/, "").split("\n").length - 1;
  const lines = text.split("\n");
  const block = topLevelBlocks(text).find((b) => b.start <= first && last <= b.end);
  if (!block) return WHOLE_FILE;
  // touching a block's edge next to a non-blank line: git would see adjacent changes
  if (first === block.start && !blank(lines[first - 1]) && first > 0) return WHOLE_FILE;
  if (last === block.end && !blank(lines[last + 1]) && last + 1 < lines.length) return WHOLE_FILE;
  return block.name;
}

/** The chunk a tool call writes in a file whose current content is `text` (undefined: new file). */
export function chunkOf(toolName: string, toolInput: unknown, text: string | undefined): string {
  if (text === undefined) return WHOLE_FILE;
  const input = (toolInput ?? {}) as {
    old_string?: unknown;
    replace_all?: unknown;
    edits?: { old_string?: unknown; replace_all?: unknown }[];
  };
  const edits =
    toolName === "Edit"
      ? [input]
      : toolName === "MultiEdit" && Array.isArray(input.edits)
        ? input.edits
        : undefined;
  if (!edits?.length) return WHOLE_FILE;
  const chunks = new Set(
    edits.map((e) =>
      typeof e.old_string === "string"
        ? chunkOfEdit(text, e.old_string, e.replace_all === true)
        : WHOLE_FILE,
    ),
  );
  return chunks.size === 1 ? ([...chunks][0] as string) : WHOLE_FILE;
}

/** Whether two leases on the same file can't be held at once. */
export function chunksConflict(a: string, b: string): boolean {
  return a === WHOLE_FILE || b === WHOLE_FILE || a === b;
}
