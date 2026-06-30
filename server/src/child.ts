import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  ldMcpServers,
  isLdToolName,
  isReadOnlyLdTool,
  LD_TOOLS_NOTE,
  type LdTools,
} from "./ldtools.js";
import type { CommandSink } from "./conductor.js";

const CHILD_SYSTEM = `You are an EXPLORER. You investigate ONE subtask by reading
and searching the codebase (READ-ONLY). You never modify code. The ONLY file you
may write is your own brief (given below) — append findings to it. Be concise and
concrete; cite real files, paths, and symbols.`;

const READ_TOOLS = ["Read", "Grep", "Glob"];
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit"];

function userMsg(text: string): SDKUserMessage {
  return { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
}

function pushable() {
  const queue: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  async function* gen(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (queue.length) yield queue.shift()!;
      if (ended) return;
      await new Promise<void>((r) => (wake = r));
    }
  }
  return {
    stream: gen(),
    push(text: string) {
      queue.push(userMsg(text));
      wake?.();
      wake = null;
    },
    end() {
      ended = true;
      wake?.();
      wake = null;
    },
  };
}

export interface Child {
  /** Send a message to the explorer (a new turn); streams output back. */
  send(text: string): Promise<void>;
  /** Write a full self-contained summary to the brief, resolves when done. */
  save(): Promise<void>;
  /** Stop the explorer early. */
  interrupt(): Promise<void>;
  /** Brief file contents + last summary text (findings to hand to the parent). */
  collectFindings(): Promise<string>;
}

/**
 * @param subtaskSlug name of this subtask's md inside the goal folder
 * @param workDir     repo to explore (cwd, read-only)
 * @param goalDir     the goal's history folder (holds the goal doc + this brief)
 */
export interface ChildOpts {
  /** Session id of a fork of the conductor — the child inherits its context. */
  forkSid?: string | null;
  title?: string;
  description?: string;
  /** Resuming a previously-saved subtask (read its prior `.md` and continue). */
  reopen?: boolean;
}

/**
 * @param subtaskSlug name of this subtask's md inside the goal folder
 * @param repoRoot    repo to explore (cwd, read-only) — the whole repo
 * @param goalDir     the goal's history folder (holds the goal doc + this brief)
 */
export function startChild(
  subtaskSlug: string,
  repoRoot: string,
  goalDir: string,
  onOutput: (text: string) => void,
  onIdle: () => void,
  sink: CommandSink,
  ld: LdTools | null = null,
  opts: ChildOpts = {},
): Child {
  const workDir = repoRoot;
  const goalSlug = path.basename(goalDir);
  const specFile = path.resolve(goalDir, `${subtaskSlug}.md`);
  const relGoalDir = path.relative(workDir, path.resolve(goalDir)) || ".";
  const title = opts.title ?? subtaskSlug.replace(/-/g, " ");
  const input = pushable();

  const canUseTool = async (tool: string, inp: Record<string, unknown>) => {
    if (READ_TOOLS.includes(tool)) return { behavior: "allow" as const, updatedInput: inp };
    if (isLdToolName(tool)) {
      const ok = isReadOnlyLdTool(tool);
      console.log(`[ld-tool] explorer ${ok ? "use" : "deny"} ${tool}`);
      return ok
        ? { behavior: "allow" as const, updatedInput: inp }
        : { behavior: "deny" as const, message: "Only read-only LaunchDarkly research tools are allowed." };
    }
    if (WRITE_TOOLS.includes(tool)) {
      const resolved = path.resolve(workDir, String(inp.file_path ?? ""));
      if (resolved === specFile) return { behavior: "allow" as const, updatedInput: inp };
      return { behavior: "deny" as const, message: "Explorer may only write its own subtask brief." };
    }
    return { behavior: "deny" as const, message: `${tool} is not permitted for an explorer.` };
  };

  const response = query({
    prompt: input.stream,
    options: {
      cwd: workDir,
      systemPrompt: CHILD_SYSTEM + (ld ? LD_TOOLS_NOTE : ""),
      allowedTools: READ_TOOLS,
      disallowedTools: ["Bash", "NotebookEdit"],
      canUseTool,
      ...(opts.forkSid ? { resume: opts.forkSid } : {}),
      ...(ld ? { mcpServers: ldMcpServers(ld) } : {}),
    },
  });

  let finalText = "";
  let ended = false; // set once the query loop exits (natural end, interrupt, or error)
  // One entry per pushed turn, resolved + finished when that turn's `result` arrives.
  const turns: Array<{ resolve: () => void; cmdId: string }> = [];
  function pushTurn(text: string, label: string): Promise<void> {
    return new Promise<void>((resolve) => {
      // If the explorer has already stopped (e.g. cancelled), don't hang waiting
      // for a result that will never come — resolve immediately.
      if (ended) {
        resolve();
        return;
      }
      const cmdId = sink.start(label, () => void response.interrupt());
      turns.push({ resolve, cmdId });
      input.push(text);
    });
  }

  // Consume the stream for the life of the explorer (multi-turn).
  (async () => {
    try {
      for await (const msg of response) {
        if (msg.type === "assistant") {
          for (const block of msg.message.content) {
            if (block.type === "text" && block.text) {
              onOutput(block.text);
              finalText += block.text;
            }
          }
        } else if (msg.type === "result") {
          if (msg.subtype === "success" && msg.result) finalText = msg.result;
          const t = turns.shift();
          if (t)
            sink.finish(t.cmdId, {
              status: msg.subtype === "success" ? "ok" : "error",
              durationMs: msg.duration_ms ?? 0,
              outputTokens: msg.subtype === "success" ? (msg.usage?.output_tokens ?? 0) : 0,
              costUsd: msg.subtype === "success" ? (msg.total_cost_usd ?? 0) : 0,
            });
          t?.resolve();
          onIdle();
        }
      }
    } catch {
      // interrupted or stream error
    } finally {
      ended = true;
      input.end();
      // Resolve + close out any in-flight turns (cancelled/stopped).
      while (turns.length) {
        const t = turns.shift()!;
        sink.finish(t.cmdId, { status: "cancelled", durationMs: 0, outputTokens: 0, costUsd: 0 });
        t.resolve();
      }
    }
  })();

  // Initial turn (fire-and-forget; its result resolves via the queue).
  const scope = opts.description ? `Your subtask: "${title}" — ${opts.description}` : `Your subtask: "${title}"`;
  const writeNote = `Record findings by writing \`${relGoalDir}/${subtaskSlug}.md\` (the ONLY file you may write); give a concise summary when done.`;
  let initial: string;
  if (opts.forkSid && opts.reopen) {
    initial = `You continue from the conductor's research (its full context is already loaded). You are RESUMING this subtask — your prior record is in \`${relGoalDir}/${subtaskSlug}.md\`; read it, then continue investigating READ-ONLY and update that file. ${scope}`;
  } else if (opts.forkSid) {
    initial = `You continue from the conductor's research — you already have its full context for this goal, so don't re-derive it. ${scope}. Investigate it READ-ONLY (Read/Grep/Glob). ${writeNote}`;
  } else {
    // Fallback (no fork available): bootstrap from the goal doc.
    initial = `First read \`${relGoalDir}/${goalSlug}.md\` (the overall goal) for context. ${scope}. Then explore the codebase READ-ONLY (Read/Grep/Glob). ${writeNote}`;
  }
  void pushTurn(initial, "explore");

  return {
    send: (text) => pushTurn(text, "message"),
    save: () =>
      pushTurn(
        `Write a FULL, self-contained summary of your investigation to \`${relGoalDir}/${subtaskSlug}.md\` (you may rewrite/extend it): what you were asked, what you found (with concrete files/paths), your conclusions, and any open questions. This is the saved record of this subtask.`,
        "save",
      ),
    interrupt: () => response.interrupt(),
    collectFindings: async () => {
      let spec = "";
      try {
        spec = (await readFile(specFile, "utf8")).trim();
      } catch {
        /* may not exist if interrupted early */
      }
      const summary = finalText.trim();
      return (
        [spec && `Brief + findings (${subtaskSlug}.md):\n${spec}`, summary && `Summary:\n${summary}`]
          .filter(Boolean)
          .join("\n\n") || "(no findings captured)"
      );
    },
  };
}
