import { existsSync } from "node:fs";
import path from "node:path";

// Integrates LaunchDarkly's `research` repo tooling (the `ld-tools` MCP server)
// into the conductor + explorers, but ONLY when the working directory is inside
// the launchdarkly folder, and ONLY for read-only research operations.

export interface LdTools {
  /** Absolute path to the research repo's `ld` binary. */
  command: string;
}

/**
 * Find the research repo by walking up from `workDir` for an ancestor that
 * contains `research/ld`. Returns null if not found (so the feature is a no-op
 * outside the launchdarkly folder). `LD_RESEARCH_DIR` overrides detection.
 */
export function detectLdTools(workDir: string): LdTools | null {
  const override = process.env.LD_RESEARCH_DIR;
  if (override) {
    const cmd = path.join(override, "ld");
    return existsSync(cmd) ? { command: cmd } : null;
  }
  let dir = path.resolve(workDir);
  for (;;) {
    const cand = path.join(dir, "research", "ld");
    if (existsSync(cand)) return { command: cand };
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** query() `mcpServers` entry registering ld-tools over stdio. */
export function ldMcpServers(ld: LdTools): Record<string, { type: "stdio"; command: string; args: string[] }> {
  return { "ld-tools": { type: "stdio", command: ld.command, args: ["mcp"] } };
}

// Deny ld-tools whose name implies a mutation; allow the rest (search/get/list/
// research/who/...). Keeps the read-only-research contract intact.
const MUTATING =
  /(^|_)(send|create|update|delete|toggle|add|comment|react|archive|assign|transition|trash|modify|remove|upload|publish|unpublish|copy|share|insert|append|clear|patch|reopen|edit|set)(_|$)/;

export function isLdToolName(toolName: string): boolean {
  return toolName.startsWith("mcp__ld-tools__");
}

export function isReadOnlyLdTool(toolName: string): boolean {
  const m = toolName.match(/^mcp__ld-tools__(.+)$/);
  if (!m) return false;
  const suffix = m[1];
  if (suffix === "ld_execute") return false; // Code Mode can run mutating ops
  return !MUTATING.test(suffix);
}

export const LD_TOOLS_NOTE = `

You ALSO have LaunchDarkly research tools available as MCP tools named \`mcp__ld-tools__*\` — e.g. \`ld_research\` (broad search), \`ld_slack_search\`, \`ld_confluence_search\`, \`ld_jira_search\`, \`ld_github_*\`, \`ld_who\`. Use them proactively to gather company context (decisions, tickets, threads, ownership, prior art) relevant to the goal and to each subtask. They are READ-ONLY here — mutating operations are blocked.`;
