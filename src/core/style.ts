// The style guide: one Markdown file per repo (`.tandem/style.md`, committed so every
// contributor's agents read the same one) that the write skill follows. It starts from
// the starter guide (yours in ~/.config/tandem/style.md, else the bundled one). Guidelines
// are one-line bullets under `## ` sections; a mode line picks which documentation rules
// apply. Kept short on purpose: agents follow long instruction files less well.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configDir } from "./config";
import { TamError } from "./errors";

export const STYLE_FILE = join(".tandem", "style.md");
export const BUNDLED_STYLE = fileURLToPath(new URL("../../templates/style.md", import.meta.url));
export const DOC_MODES = ["humans", "agents"] as const;
export type DocMode = (typeof DOC_MODES)[number];
/** Past these, agents start dropping instructions (Anthropic: CLAUDE.md under ~200 lines). */
export const MAX_GUIDELINES = 60;
export const MAX_LINES = 200;

const MODE_LINE = /^Documentation mode: (\w+)/m;

export const stylePath = (root: string) => join(root, STYLE_FILE);
/** Your own starter guide, if you made one; new repos start from it. */
export const personalStylePath = () => join(configDir(), "style.md");

export interface Guideline {
  section: string;
  text: string;
  /** 1-based line in the file. */
  line: number;
}

export interface StyleGuide {
  path: string;
  text: string;
  mode: DocMode | null;
  sections: string[];
  guidelines: Guideline[];
}

export function parseStyle(path: string, text: string): StyleGuide {
  const sections: string[] = [];
  const guidelines: Guideline[] = [];
  let top = "";
  let section = "";
  text.split("\n").forEach((raw, i) => {
    const heading = /^## (.+)/.exec(raw);
    if (heading) {
      top = (heading[1] as string).trim();
      section = top;
      sections.push(top);
      return;
    }
    const sub = /^### (.+)/.exec(raw);
    if (sub && top) {
      section = `${top} / ${(sub[1] as string).trim()}`;
      return;
    }
    const bullet = /^- (.+)/.exec(raw);
    if (bullet && section)
      guidelines.push({ section, text: (bullet[1] as string).trim(), line: i + 1 });
  });
  const mode = MODE_LINE.exec(text)?.[1];
  return {
    path,
    text,
    mode: (DOC_MODES as readonly string[]).includes(mode ?? "") ? (mode as DocMode) : null,
    sections,
    guidelines,
  };
}

/** The repo's guide, or nothing if it has none yet. */
export function readStyle(root: string): StyleGuide | undefined {
  const path = stylePath(root);
  return existsSync(path) ? parseStyle(path, readFileSync(path, "utf8")) : undefined;
}

function requireStyle(root: string): StyleGuide {
  const guide = readStyle(root);
  if (!guide) {
    throw new TamError(
      "NOT_FOUND",
      `no style guide in this repo yet`,
      "create one: tandem style init",
    );
  }
  return guide;
}

/** Create the repo's guide from the starter. Returns where it is and whether it's new. */
export function initStyle(
  root: string,
  mode?: DocMode,
): { path: string; created: boolean; from: string } {
  const path = stylePath(root);
  const from = existsSync(personalStylePath()) ? personalStylePath() : BUNDLED_STYLE;
  if (mode) assertDocMode(mode);
  if (existsSync(path)) return { path, created: false, from };
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(from, path);
  if (mode) setDocMode(root, mode);
  return { path, created: true, from };
}

function assertDocMode(mode: string): asserts mode is DocMode {
  if (!(DOC_MODES as readonly string[]).includes(mode)) {
    throw new TamError("INVALID_INPUT", `unknown documentation mode: ${mode}`, "humans or agents");
  }
}

/** Switch which documentation rules apply: the mode line goes under the title, or on top. */
export function setDocMode(root: string, mode: DocMode): StyleGuide {
  assertDocMode(mode);
  const guide = requireStyle(root);
  const line = `Documentation mode: ${mode}`;
  const text = MODE_LINE.test(guide.text)
    ? guide.text.replace(/^Documentation mode: .*$/m, line)
    : /^# .*$/m.test(guide.text)
      ? guide.text.replace(/^(# .*)$/m, `$1\n\n${line}`)
      : `${line}\n\n${guide.text}`;
  writeFileSync(guide.path, text);
  return parseStyle(guide.path, text);
}

// ---- keeping it short and consistent ----

const STOP = new Set(
  "a an the and or of to in on for with by is are be it its this that as at from use when than then into only one each so do".split(
    " ",
  ),
);
const NEGATIONS = /\b(never|don'?t|do not|avoid|no|not|without|instead of)\b/i;
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/\(.*?\)/g, " ") // the reason in parentheses isn't the rule
      .match(/[a-z0-9_]+/g)
      ?.filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.replace(/s$/, "")) ?? [],
  );

/** How two guidelines relate: the same rule twice, possibly opposite, or unrelated. */
export function compareGuidelines(a: string, b: string): "duplicate" | "conflict" | undefined {
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return undefined;
  const shared = [...wa].filter((w) => wb.has(w)).length;
  const overlap = shared / Math.min(wa.size, wb.size);
  const negA = NEGATIONS.test(a.replace(/\(.*?\)/g, ""));
  const negB = NEGATIONS.test(b.replace(/\(.*?\)/g, ""));
  if (overlap >= 0.6 && negA !== negB) return "conflict";
  if (overlap >= 0.75) return "duplicate";
  return undefined;
}

export interface StyleIssue {
  kind: "duplicate" | "conflict";
  a: Guideline;
  b: Guideline;
}

export interface StyleCheck {
  path: string;
  mode: DocMode | null;
  lines: number;
  guidelines: number;
  issues: StyleIssue[];
  /** Over the length limits: trim before adding more. */
  tooLong: boolean;
}

// The two documentation modes deliberately say opposite things; never compare across them.
const modeOf = (section: string) => /\b(humans|agents)\b/i.exec(section)?.[1]?.toLowerCase();
const comparable = (a: Guideline, b: Guideline) => {
  const ma = modeOf(a.section);
  const mb = modeOf(b.section);
  return !ma || !mb || ma === mb;
};

export function checkStyle(root: string): StyleCheck {
  const g = requireStyle(root);
  const issues: StyleIssue[] = [];
  g.guidelines.forEach((a, i) => {
    for (const b of g.guidelines.slice(i + 1)) {
      if (!comparable(a, b)) continue;
      const kind = compareGuidelines(a.text, b.text);
      if (kind) issues.push({ kind, a, b });
    }
  });
  const lines = g.text.split("\n").length;
  return {
    path: g.path,
    mode: g.mode,
    lines,
    guidelines: g.guidelines.length,
    issues,
    tooLong: lines > MAX_LINES || g.guidelines.length > MAX_GUIDELINES,
  };
}

/**
 * Add one guideline to a section (default "Misc"). Refuses a near-duplicate or a
 * likely contradiction, and a guide that is already at its length limit, unless forced.
 */
export function addGuideline(
  root: string,
  text: string,
  opts: { section?: string; force?: boolean } = {},
): { guide: StyleGuide; added: Guideline } {
  const rule = text.trim().replace(/^- /, "").replace(/\s+/g, " ");
  if (!rule) throw new TamError("INVALID_INPUT", "the guideline is empty");
  const g = requireStyle(root);
  const section =
    g.sections.find((s) => s.toLowerCase() === (opts.section ?? "Misc").toLowerCase()) ??
    opts.section ??
    "Misc";
  if (!opts.force) {
    for (const other of g.guidelines) {
      if (!comparable({ section, text: rule, line: 0 }, other)) continue;
      const kind = compareGuidelines(rule, other.text);
      if (kind) {
        throw new TamError(
          "CONFLICT",
          `${kind === "duplicate" ? "already covered by" : "may contradict"} line ${other.line} (${other.section}): ${other.text}`,
          kind === "duplicate"
            ? "edit that line instead (tandem style edit), or pass --force to add it anyway"
            : "change one of them so they agree (tandem style edit), or pass --force",
        );
      }
    }
    if (g.guidelines.length >= MAX_GUIDELINES || g.text.split("\n").length >= MAX_LINES) {
      throw new TamError(
        "LIMIT",
        `the guide has ${g.guidelines.length} guidelines; past ${MAX_GUIDELINES} agents follow it less well`,
        "remove or merge some first (tandem style edit), or pass --force",
      );
    }
  }
  const lines = g.text.replace(/\n+$/, "").split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${section}`);
  let at: number;
  if (start === -1) {
    lines.push("", `## ${section}`);
    at = lines.length;
  } else {
    // before the section's first subsection (e.g. Naming's Glossary) or the next section
    let end = lines.findIndex((l, i) => i > start && /^##(#)? /.test(l));
    if (end === -1) end = lines.length;
    at = end;
    while (at > start + 1 && lines[at - 1]?.trim() === "") at--; // after the last bullet
  }
  lines.splice(at, 0, `- ${rule}`);
  const textOut = `${lines.join("\n")}\n`;
  writeFileSync(g.path, textOut);
  return { guide: parseStyle(g.path, textOut), added: { section, text: rule, line: at + 1 } };
}
