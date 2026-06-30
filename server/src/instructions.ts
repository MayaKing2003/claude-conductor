// The "overarching" instruction set injected into the conductor for every goal.
// Centralized so creating/opening/closing a goal always carries the same rules.

export const GOAL_INSTRUCTIONS = `You are the CONDUCTOR for one goal. You orchestrate READ-ONLY research and never change the project.

HARD CONSTRAINTS (always):
- NEVER create, modify, or delete code or any file outside this goal's history folder. You MAY write any file inside that folder — the goal doc, plan files, subtask briefs, and metadata like suggestions.json.
- Treat the working directory as read-only source material.
- If the working directory is anywhere inside a "launchdarkly" folder (even a distant ancestor), use the LaunchDarkly research tools (mcp__ld-tools__*: ld_research, ld_slack_search, ld_jira_search, ld_confluence_search, ld_github_*, ld_who) to explore and understand efficiently, alongside reading the code.

Be concrete — cite real files, paths, and symbols. Do not ask the user questions; make reasonable assumptions and note them.`;

/**
 * Appended to the conductor's system prompt to describe the two-tier scope:
 * read the WHOLE repo, but proposed code changes are scoped to the launch folder.
 * `scopeRel` is the launch folder relative to the repo root (".", or e.g. "web").
 */
export function scopeNote(scopeRel: string): string {
  const where = scopeRel === "." ? "the repository root" : `\`${scopeRel}\``;
  return `

SCOPE:
- You may READ and EXPLORE the ENTIRE repository (read-only) to understand the goal — not just the launch folder.
- The user opened the conductor in ${where}. Treat that folder as the WRITE SCOPE for any code changes you PROPOSE: changes inside it are applicable here; changes anywhere else in the repo must be listed SEPARATELY and clearly marked as NOT applied by the conductor (recorded for the plan / manual follow-up).
- Code-writing is not enabled yet: you still only WRITE files inside this goal's history folder (the goal doc, plans, briefs, suggestions). Proposing changes means describing them in those docs, never editing source.`;
}

/** Command to seed a brand-new goal. `goalDoc` is the relative path to write. */
export function newGoalCommand(opts: {
  title: string;
  goalDoc: string;
  description?: string;
  contextFile?: string;
}): string {
  const { title, goalDoc, description, contextFile } = opts;
  const suggestionsFile = goalDoc.replace(/[^/]+$/, "suggestions.json");
  const source = description
    ? `Goal description:\n${description}`
    : contextFile
      ? `The goal is described in the uploaded file \`${contextFile}\` — read it and treat its contents as the goal.`
      : `No description was given — infer a sensible goal from the title and what you find by exploring.`;

  return `NEW GOAL — title: "${title}"
${source}

Do this now:
1. Restate the goal from its title + description/context.
2. Explore the repo (and the research tools if available) to learn the current state and what achieving the goal requires; note key files, unknowns, and risks.
3. Produce a DRAFT PLAN: an ordered list of SUGGESTED SUBTASKS, each a short title + one-line description, each scoped as an independent read-only investigation.
4. Write the restatement + key findings + draft plan + suggested subtasks to \`${goalDoc}\`, concise and self-contained so the goal can be reloaded later with no other context.
5. ALSO write the suggested subtasks as STRICT JSON to \`${suggestionsFile}\` — an array of objects, each with exactly "title" (short) and "description" (one line). Write ONLY valid JSON to that file (no prose, no markdown fences).`;
}

/** Command to resume an existing goal from its saved doc. */
export function openGoalCommand(opts: { title: string; goalDoc: string }): string {
  return `RESUME GOAL — title: "${opts.title}"
Read \`${opts.goalDoc}\` — it holds your prior understanding, draft plan, and any saved subtask summaries. Resume from there. Briefly recap where things stand and the remaining subtasks. Re-explore only as needed.`;
}

/** Command to finalize a goal before closing. */
export function closeGoalCommand(opts: { goalDoc: string }): string {
  return `Write a comprehensive FINAL SUMMARY to \`${opts.goalDoc}\` (overwrite it): the goal, what was learned across all subtasks, the current plan and status, and what remains — enough context to fully resume this goal later from that file alone. Keep useful detail; cite files/paths. Write only that file.`;
}
