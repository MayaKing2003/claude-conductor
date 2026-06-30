import { query, forkSession } from "@anthropic-ai/claude-agent-sdk";
import path from "node:path";
import {
  ldMcpServers,
  isLdToolName,
  isReadOnlyLdTool,
  LD_TOOLS_NOTE,
  type LdTools,
} from "./ldtools.js";
import { GOAL_INSTRUCTIONS, scopeNote } from "./instructions.js";

const READ_TOOLS = ["Read", "Grep", "Glob"];
const WRITE_TOOLS = ["Write", "Edit", "MultiEdit"];

/**
 * One tiny throwaway query to confirm Claude is actually reachable (login/auth).
 * Returns false on any error or timeout rather than throwing.
 */
export async function checkClaude(cwd: string): Promise<boolean> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 45000);
  try {
    const response = query({
      prompt: "Reply with the single word OK.",
      options: { cwd, maxTurns: 1, allowedTools: [], disallowedTools: ["Bash"], abortController: ac },
    });
    for await (const msg of response) {
      if (msg.type === "result") return msg.subtype === "success";
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface GoalProposal {
  title: string;
  description: string;
  /** The intake session id, to be forked as the new goal's conductor seed. */
  sessionId: string | null;
}

/**
 * Explore the working directory READ-ONLY and propose a worthwhile goal to
 * investigate (title + description). Returns the intake session id so the
 * caller can fork it — the resulting goal conductor then inherits this
 * exploration instead of re-running it. Returns an empty title on failure.
 */
export async function exploreAndPropose(
  workDir: string,
  ld: LdTools | null = null,
  seedSessionId: string | null = null,
  focus: string | null = null,
): Promise<GoalProposal> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 180000);
  let sessionId: string | null = null;
  let text = "";

  // When seeded from an existing (e.g. terminal) session, propose FROM its
  // already-explored context instead of exploring cold. Fork it first so we
  // never mutate the caller's session.
  let resume: string | null = null;
  if (seedSessionId) {
    try {
      ({ sessionId: resume } = await forkSession(seedSessionId, { dir: workDir }));
    } catch {
      resume = null; // fall back to a fresh exploration
    }
  }
  const prompt = resume
    ? "Using everything you've ALREADY explored in this session, propose ONE worthwhile goal to investigate next " +
      "(e.g. understand a subsystem, trace a flow, assess a risk). Don't re-explore — draw on what you know. Reply " +
      'with STRICT JSON ONLY (no prose, no code fences): {"title": "<short, specific goal title>", "description": ' +
      '"<one concrete paragraph describing what to investigate and why>"}.'
    : "You are exploring this codebase READ-ONLY to propose ONE worthwhile goal someone could investigate next " +
      "(e.g. understand a subsystem, trace a flow, assess a risk). Briefly scan the working directory to ground " +
      "your proposal in what's actually here. Then reply with STRICT JSON ONLY (no prose, no code fences) of the " +
      'form {"title": "<short, specific goal title>", "description": "<one concrete paragraph describing what to ' +
      'investigate and why>"}.';
  const focusedPrompt = focus
    ? `${prompt}\n\nThe user is specifically interested in: "${focus}". Center the proposed goal on that.`
    : prompt;

  const canUseTool = async (tool: string, input: Record<string, unknown>) => {
    if (READ_TOOLS.includes(tool)) return { behavior: "allow" as const, updatedInput: input };
    if (isLdToolName(tool)) {
      return isReadOnlyLdTool(tool)
        ? { behavior: "allow" as const, updatedInput: input }
        : { behavior: "deny" as const, message: "Only read-only LaunchDarkly research tools are allowed." };
    }
    return { behavior: "deny" as const, message: `${tool} is not permitted while proposing a goal.` };
  };

  try {
    const response = query({
      prompt: focusedPrompt,
      options: {
        cwd: workDir,
        allowedTools: READ_TOOLS,
        disallowedTools: ["Bash", "NotebookEdit", ...WRITE_TOOLS],
        canUseTool,
        abortController: ac,
        maxTurns: 16,
        ...(resume ? { resume } : {}),
        ...(ld ? { mcpServers: ldMcpServers(ld) } : {}),
      },
    });
    for await (const msg of response) {
      const sid = (msg as { session_id?: string }).session_id;
      if (sid) sessionId = sid;
      if (msg.type === "assistant") {
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text) text += block.text;
        }
      }
    }
  } catch {
    // fall through to parse whatever (if anything) was collected
  } finally {
    clearTimeout(timer);
  }

  const parsed = parseProposal(text);
  return { title: parsed.title, description: parsed.description, sessionId };
}

function parseProposal(text: string): { title: string; description: string } {
  const empty = { title: "", description: "" };
  if (!text) return empty;
  // Prefer a fenced or bare JSON object containing "title".
  const match = text.match(/\{[\s\S]*"title"[\s\S]*\}/);
  const raw = match ? match[0] : text;
  try {
    const obj = JSON.parse(raw) as { title?: unknown; description?: unknown };
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    const description = typeof obj.description === "string" ? obj.description.trim() : "";
    return { title, description };
  } catch {
    return empty;
  }
}

/** Lets a session register/finish trackable, cancellable commands. */
export interface CommandSink {
  /** Register a starting command; returns its id. `cancel` aborts it. */
  start(label: string, cancel: () => void): string;
  finish(
    id: string,
    info: { status: "ok" | "cancelled" | "error"; durationMs: number; outputTokens: number; costUsd: number },
  ): void;
}

/** A persistent, multi-turn parent session scoped to one goal (resume-based). */
export interface Parent {
  /** Run a free-form command/message as the next turn (resolves on completion). */
  send(text: string): Promise<void>;
  /** Ask the conductor to author <subtaskSlug>.md in the goal folder. */
  requestSubtaskSpec(title: string, subtaskSlug: string, description: string): Promise<void>;
  /** Feed an explorer's findings back into the conductor's context. */
  ingestFindings(title: string, findings: string): Promise<void>;
  /**
   * Have the conductor READ a subtask's findings file (<slug>.md) and integrate
   * its in-depth exploration into the overall goal plan (<goal>-plan.md).
   */
  integrateSubtask(title: string, subtaskSlug: string): Promise<void>;
  /** Write a focused, actionable plan for the whole goal to <goal>-plan.md. */
  writeGoalPlan(): Promise<void>;
  /** Write a focused plan for one subtask to plan/<subtask>-plan.md. */
  writeSubtaskPlan(title: string, subtaskSlug: string): Promise<void>;
  /**
   * Using everything explored + all ingested explorer findings, propose CONCRETE
   * code changes for the goal and write them to <goal>-changes.md. Read-only:
   * it writes only that suggestions file, never source. When `inScopeOnly` is
   * true, it must find an approach confined to the scope folder (out-of-scope
   * needs become listed blockers, not proposed edits).
   */
  suggestChanges(inScopeOnly: boolean): Promise<void>;
  /**
   * Fork the conductor's current session into a new independent branch so an
   * explorer can inherit all of its explored context. Returns the fork's session
   * id, or null if the conductor has no session yet (no turn completed).
   */
  fork(): Promise<string | null>;
}

/**
 * @param repoRoot the repo to explore (cwd, read-only) — the whole repo
 * @param goalDir  the goal's history folder — the ONLY place writes are allowed
 * @param scopeDir the launch folder — the WRITE SCOPE for proposed code changes
 */
export function startParent(
  repoRoot: string,
  goalDir: string,
  scopeDir: string,
  onOutput: (text: string) => void,
  onIdle: () => void,
  sink: CommandSink,
  ld: LdTools | null = null,
  seedSessionId: string | null = null,
): Parent {
  const workDir = repoRoot;
  const goalDirResolved = path.resolve(goalDir);
  const scopeRel = path.relative(repoRoot, path.resolve(scopeDir)) || ".";
  // When seeded from an intake fork, the parent's first turn resumes that
  // branch and thus inherits the exploration done while proposing the goal.
  let sessionId: string | null = seedSessionId;

  const canUseTool = async (tool: string, input: Record<string, unknown>) => {
    if (READ_TOOLS.includes(tool)) return { behavior: "allow" as const, updatedInput: input };
    if (isLdToolName(tool)) {
      const ok = isReadOnlyLdTool(tool);
      console.log(`[ld-tool] conductor ${ok ? "use" : "deny"} ${tool}`);
      return ok
        ? { behavior: "allow" as const, updatedInput: input }
        : { behavior: "deny" as const, message: "Only read-only LaunchDarkly research tools are allowed." };
    }
    if (WRITE_TOOLS.includes(tool)) {
      const resolved = path.resolve(workDir, String(input.file_path ?? ""));
      if (resolved === goalDirResolved || resolved.startsWith(goalDirResolved + path.sep)) {
        return { behavior: "allow" as const, updatedInput: input };
      }
      return {
        behavior: "deny" as const,
        message: "Conductor may only write inside this goal's history folder.",
      };
    }
    return { behavior: "deny" as const, message: `${tool} is not permitted for the conductor.` };
  };

  async function runTurn(text: string, label: string): Promise<void> {
    const ac = new AbortController();
    const cmdId = sink.start(label, () => ac.abort());
    let outputTokens = 0;
    let costUsd = 0;
    let durationMs = 0;
    let status: "ok" | "cancelled" | "error" = "ok";
    const response = query({
      prompt: text,
      options: {
        cwd: workDir,
        systemPrompt: GOAL_INSTRUCTIONS + scopeNote(scopeRel) + (ld ? LD_TOOLS_NOTE : ""),
        allowedTools: READ_TOOLS,
        disallowedTools: ["Bash", "NotebookEdit"],
        canUseTool,
        abortController: ac,
        ...(ld ? { mcpServers: ldMcpServers(ld) } : {}),
        ...(sessionId ? { resume: sessionId } : {}),
      },
    });
    try {
      for await (const msg of response) {
        const sid = (msg as { session_id?: string }).session_id;
        if (sid) sessionId = sid;
        if (msg.type === "assistant") {
          for (const block of msg.message.content) {
            if (block.type === "text" && block.text) onOutput(block.text);
          }
        } else if (msg.type === "result") {
          durationMs = msg.duration_ms ?? 0;
          if (msg.subtype === "success") {
            outputTokens = msg.usage?.output_tokens ?? 0;
            costUsd = msg.total_cost_usd ?? 0;
          } else {
            status = "error";
          }
        }
      }
    } catch {
      status = ac.signal.aborted ? "cancelled" : "error";
    } finally {
      sink.finish(cmdId, { status, durationMs, outputTokens, costUsd });
      onIdle();
    }
  }

  // Serialize turns so context order is preserved.
  let tail: Promise<void> = Promise.resolve();
  function enqueue(text: string, label: string): Promise<void> {
    const p = tail.then(() => runTurn(text, label));
    tail = p.catch(() => {});
    return p;
  }

  // The goal folder name (used to reference the subtask path relative to cwd).
  const relGoalDir = path.relative(workDir, goalDirResolved) || ".";
  const goalSlug = path.basename(goalDirResolved);

  return {
    send: (text) => enqueue(text, "conductor"),
    writeGoalPlan: () =>
      enqueue(
        `Write a focused, actionable PLAN for this whole goal to \`${relGoalDir}/${goalSlug}-plan.md\` (create/overwrite it). Cover: the objective, the ordered steps/subtasks to get there, key files/areas involved, risks, and what "done" looks like. Self-contained and concrete. Write ONLY that file.`,
        "goal plan",
      ),
    writeSubtaskPlan: (title, subtaskSlug) =>
      enqueue(
        `Write a focused PLAN for the subtask "${title}" to \`${relGoalDir}/plan/${subtaskSlug}-plan.md\` (create/overwrite it). Cover: what this subtask should accomplish, the concrete approach/steps, the specific files/symbols involved, and how it fits the overall goal. Self-contained and concrete. Write ONLY that file.`,
        "subtask plan",
      ),
    requestSubtaskSpec: (title, subtaskSlug, description) =>
      enqueue(
        `Author the file \`${relGoalDir}/${subtaskSlug}.md\`. It must be a COMPLETE, self-contained brief for a separate explorer agent that has NO other context and will only read & explore the codebase (it never modifies code).\n\n` +
          `Subtask title: "${title}"\n\nWhat it should investigate:\n${description}\n\n` +
          `Include everything the explorer needs — relevant files, paths, components, terminology, and what "done" looks like — drawn from your understanding of this goal. Write ONLY that one file.`,
        "brief",
      ),
    ingestFindings: (title, findings) =>
      enqueue(
        `An explorer working on subtask "${title}" has finished. Integrate these findings into your understanding of the goal (note anything that changes the plan or open questions):\n\n${findings}`,
        "ingest findings",
      ),
    integrateSubtask: (title, subtaskSlug) =>
      enqueue(
        `An explorer has done an in-depth investigation of the subtask "${title}" and saved its findings to \`${relGoalDir}/${subtaskSlug}.md\`. READ that file now, then INTEGRATE what it learned into the overall goal plan \`${relGoalDir}/${goalSlug}-plan.md\` (create it if it doesn't exist yet): fold the new findings into the objective, the ordered steps, the key files/areas, the risks, and the open questions so the plan reflects this deeper exploration. Keep it self-contained and concrete. Write ONLY \`${goalSlug}-plan.md\`.`,
        "integrate subtask",
      ),
    suggestChanges: (inScopeOnly: boolean) => {
      const changesFile = `${relGoalDir}/${goalSlug}-changes.md`;
      const where = scopeRel === "." ? "the repository root" : `\`${scopeRel}\``;
      const detail =
        `For each proposed change include: the target file path, a one-line rationale, and the specific edit shown as a unified diff or a clear before/after snippet. Order them so they could be applied in sequence. Keep edits minimal and faithful to the existing code style.`;
      const prompt = inScopeOnly
        ? `Re-plan the CONCRETE code changes for this goal, but CONSTRAINED to the write-scope folder ${where}. Find an approach that can be accomplished ENTIRELY within ${where}. Write it to \`${changesFile}\` (create/overwrite it) with these sections:\n\n` +
          `## In scope (${scopeRel})\nEvery change here MUST target a file inside ${where}. ${detail}\n\n` +
          `## Blockers (require changes outside ${where})\nIf — and only if — the goal genuinely cannot be done without edits outside ${where}, do NOT propose those edits; instead briefly list each external prerequisite and why it's needed. Write "None." if there are none.\n\n` +
          `IMPORTANT: do NOT modify any source files — you are only WRITING the single file \`${goalSlug}-changes.md\`.`
        : `Using EVERYTHING you've explored and ALL the explorer findings you've ingested, propose the CONCRETE code changes needed to accomplish this goal. Write them to \`${changesFile}\` (create/overwrite it).\n\n` +
          `Your WRITE SCOPE is ${where}. Organize the file into exactly two sections:\n\n` +
          `## In scope (${scopeRel})\nChanges inside ${where} — applicable here. ${detail}\n\n` +
          `## Out of scope (rest of repo)\nAny changes the goal needs OUTSIDE ${where}. Show the same detail, but clearly note these will NOT be applied by the conductor — they're recorded for the plan / manual follow-up. Write "None." if there are none.\n\n` +
          `Call out anything you're unsure about as an open question.\n\n` +
          `IMPORTANT: do NOT modify any source files — you are only WRITING the single file \`${goalSlug}-changes.md\`. Another agent will apply in-scope changes later.`;
      return enqueue(prompt, inScopeOnly ? "suggest changes (in-scope)" : "suggest changes");
    },
    fork: async () => (sessionId ? (await forkSession(sessionId, { dir: workDir })).sessionId : null),
  };
}
