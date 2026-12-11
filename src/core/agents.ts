// Coding agents tam can run for a task. The task's record (checkpoints, brief, history)
// belongs to the task, not the agent, so a task can switch agents and keep going.
// Claude Code gets full integration (hooks for live status, the tam MCP tools, resume).
// Codex gets the tam MCP tools through per-run config overrides; Gemini CLI gets the
// brief only. For agents without hooks, tam can't see "needs you"; when the session
// ends, the drift snapshot records whatever they committed.
import type { AgentName, Task } from "./types";

export interface AgentLaunch {
  /** Command-line arguments after the agent's command. */
  args: string[];
  /** The agent reports status through tam's hooks. */
  hooks: boolean;
}

export interface AgentLaunchInput {
  task: Task;
  /** The task brief, sent as the first message to agents without a SessionStart hook. */
  brief: string;
  initialPrompt?: string;
  /** TAM_* variables for the MCP server. */
  env: Record<string, string>;
  /** How to run `tandem mcp`. */
  mcp: { command: string; args: string[] };
}

/** Default command for each agent (TAM_AGENT_CMD overrides it, e.g. in tests). */
export const AGENT_COMMAND: Record<AgentName, string> = {
  claude: "claude",
  codex: "codex",
  gemini: "gemini",
};

// TOML basic strings share JSON's escapes for everything JSON.stringify emits.
const toml = (v: string) => JSON.stringify(v);
const tomlTable = (o: Record<string, string>) =>
  `{${Object.entries(o)
    .map(([k, v]) => `${k}=${toml(v)}`)
    .join(",")}}`;

function firstMessage(input: AgentLaunchInput, tools: boolean): string {
  const how = tools
    ? "Use the tandem MCP tools: get_task_context for the latest record, save_checkpoint before you stop and after each meaningful piece of work."
    : "Tandem's tools aren't available in this agent. Commit your work as you go with clear messages: when you exit, Tandem records your commits in the task's checkpoint.";
  return [
    input.brief,
    "",
    "---",
    `You are working on tandem task #${input.task.id}: "${input.task.title}". ${how}`,
    "",
    input.initialPrompt ?? "Continue this task from the brief above.",
  ].join("\n");
}

/** Arguments for agents other than Claude Code (whose launch lives in launch.ts). */
export function otherAgentLaunch(
  agent: Exclude<AgentName, "claude">,
  input: AgentLaunchInput,
): AgentLaunch {
  if (agent === "codex") {
    const mcp = [
      "-c",
      `mcp_servers.tandem.command=${toml(input.mcp.command)}`,
      "-c",
      `mcp_servers.tandem.args=[${input.mcp.args.map(toml).join(",")}]`,
      "-c",
      `mcp_servers.tandem.env=${tomlTable(input.env)}`,
    ];
    return { args: [...mcp, firstMessage(input, true)], hooks: false };
  }
  return { args: ["-i", firstMessage(input, false)], hooks: false };
}
