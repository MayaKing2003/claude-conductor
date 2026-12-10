// Agent-facing MCP tools. Importing this module registers every tool.

import { logBugTool } from "./bugs";
import { saveCheckpointTool } from "./checkpoint";
import { getTaskContextTool } from "./context";
import { delegateTaskTool } from "./delegate";
import { startFlowTool } from "./flow";
import { listHandoffsTool, submitHandoffTool } from "./handoff";
import { searchRecordTool } from "./search";
import { registerTools } from "./server";
import { finishStepTool } from "./step";

registerTools(
  getTaskContextTool,
  saveCheckpointTool,
  delegateTaskTool,
  submitHandoffTool,
  listHandoffsTool,
  searchRecordTool,
  finishStepTool,
  startFlowTool,
  logBugTool,
);

export * from "./server";
