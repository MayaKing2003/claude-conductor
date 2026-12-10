// Agent-facing MCP tools. Importing this module registers every tool.
import { saveCheckpointTool } from "./checkpoint";
import { getTaskContextTool } from "./context";
import { delegateTaskTool } from "./delegate";
import { listHandoffsTool, submitHandoffTool } from "./handoff";
import { searchRecordTool } from "./search";
import { registerTools } from "./server";

registerTools(
  getTaskContextTool,
  saveCheckpointTool,
  delegateTaskTool,
  submitHandoffTool,
  listHandoffsTool,
  searchRecordTool,
);

export * from "./server";
