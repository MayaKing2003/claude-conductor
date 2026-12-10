# Expansion ideas for tam

Brainstorm, 2026-12-09. Built from a scan of agent managers (Claude Squad, Conductor,
Vibe Kanban, Sculptor, Nimbalyst/Crystal, Superset/Paradev, Terragon), cloud agents
(Devin, Factory Droids, Codex cloud tasks, Linear agent integrations), memory tools
(Beads), and developer writing on running several agents at once. Sources at the end.

## What the landscape already does (so tam shouldn't just copy it)

| Pattern | Who | Note |
|---|---|---|
| A pane/worktree per agent, tab between them | Claude Squad, Superset | tam has this; it's table stakes |
| Kanban board: drag a card, an agent starts | Vibe Kanban | board-first; tam is task-tree-first |
| Review loop: line comments back to the agent, checks tab | Conductor | GUI, per-diff |
| Container isolation, "pairing mode" sync | Sculptor | heavier isolation |
| Mobile app to review and resume | Nimbalyst | GUI + phone |
| Assign an issue in Linear/Slack, agent replies there | Devin, Factory, Codex | cloud, tracker-first |
| Dependency-aware task graph as agent memory | Beads | memory for the agent, not the human |

What people complain about: **attention, not agent count, is the bottleneck.**
Notifications favour whoever pinged last. Terminals don't know agent state. Every agent
is an "open loop" in your head. Reviewing takes longer than writing.

## tam's own angle, to keep

The *task* is the unit: it outlives sessions, carries a structured record (checkpoints,
handoffs, history), and agents themselves delegate and report back. It's terminal-native,
needs no server, and keeps its state in the repo's git dir. The ideas below extend that
angle instead of adding a GUI or a cloud.

## Ideas, ranked (impact × fit ÷ effort)

### 1. Verified checkpoints ("trust, but re-run")  ★ most distinctive
Checkpoints already record `verification: [{command, result}]`. When an agent saves a
checkpoint claiming `npm test: passed`, tam re-runs those commands in the task's worktree
(in a hidden pane, time-boxed) and marks the checkpoint **verified** or **contradicted**.
The sidebar badge shows `✓ verified 3m ago` or `✗ claim failed`. Nobody else checks an
agent's own claims; this goes straight at the review bottleneck.
- Build on: `save_checkpoint`, worktrees, tmux hidden panes, history entries.
- Size: M.

### 2. "Since you last looked" briefs for the human
tam gives *agents* a brief at session start; give the *human* one too. Record when you
last viewed each task (Enter in the sidebar). Opening a task then shows a one-screen
diff of its record: new checkpoints, handoffs, commits, status changes, and how long it
waited on you. This closes the "open loop" problem from the research.
- Build on: history entries + a `task_views` table. Size: S–M.

### 3. Handoff-triggered task chains (dependencies that run themselves)
Let a task declare `--after #12`. When #12's child handoff arrives `completed`, tam starts
the dependent task's agent automatically, seeded with #12's handoff in its brief. Beads
has dependency graphs for agent memory; tam would make them *executable*, driven by
the handoff mechanism it already has.
- Build on: `submit_handoff`, `launchSession`, brief. New: `task_deps` table. Size: M.

### 4. Landing lane for child branches
`tam land <child>`: preview the merge of a child's branch into its parent's (conflicts,
diffstat, the child's recap), then merge and close the child in one step. It shows as a
"ready to land" queue in the sidebar. This is Conductor's review loop recast for
delegation trees in a terminal.
- Build on: worktrees, handoffs, recap. Size: M (git edge cases).

### 5. Agent-agnostic tasks: switch the agent, keep the thread
Because the checkpoint is the resume contract, a task could move from Claude Code to
Codex CLI or Gemini CLI (via adapters for their hook/MCP equivalents) and keep going
from the brief. "Hand this task to a different model" is a natural extension of "tasks
outlive sessions". Superset is multi-agent, but per session, not per task.
- Build on: `launch.ts` (agent command), MCP server. Size: M per adapter.

### 6. Checkpoint drift nudges
Detect when the record falls behind reality: commits since the last checkpoint, an agent
idle more than N minutes without a checkpoint, a dirty tree at session end. Then nudge
the agent with a one-line additionalContext on its next prompt, or flag it in the
sidebar. This also delivers the "automatic Stop-hook snapshot" that DEMO.md lists as
missing.
- Build on: hooks, git state, `status_changed_at`. Size: S.

### 7. Decision search across tasks: `tam why <file|word>`
Search every checkpoint's decisions, blockers and notes across all tasks (SQLite FTS5).
`tam why src/auth.ts` answers "why is it like this?" from the record, with task and date.
This is human-facing project memory; Beads' is agent-facing.
- Build on: checkpoints table, FTS5 virtual table (migration). Size: S.

### 8. Review inbox and attention budget
Combine "needs you", unread handoffs and "ready to land" into one inbox ordered by wait
time (`n` already walks the needs-you part). Add a soft concurrency cap: warn when more
agents run than you've been able to review, using the research's 3–5 rule of thumb and
your own response times from history.
- Build on: `waitingQueue`, handoffs, history. Size: S–M.

### 9. Phone pings without a GUI
On "needs you" or a handoff, send an optional push via ntfy.sh or a webhook containing
the task title, the wait time, and `tam open N`. This covers Nimbalyst's mobile value
without building an app. Off by default.
- Build on: the bell hook point. Size: S.

### 10. Tracker bridge (import in, recap out)
`tam import gh` turns GitHub issues into tasks with instructions. `tam recap --post`
writes the recap back as an issue or PR comment, and `tam pr <task>` opens a PR whose
body is the recap. Tracker-first tools go cloud-side; tam stays local and just syncs text.
- Build on: recap, `gh` CLI. Size: S–M.

## Suggested order
1. **#6 drift nudges and #7 decision search:** small, finish the "task remembers" story.
2. **#1 verified checkpoints:** the headline differentiator for a demo.
3. **#2 since-you-looked:** pairs with the attention features just shipped.
4. **#3 chains, then #4 landing lane:** make delegation trees end-to-end.
5. **#5 / #9 / #10:** reach, once the core loop is solid.

## Sources
- [Best Tools for Running Multiple Coding Agents in Parallel (agentpedia)](https://agentpedia.codes/blog/best-parallel-coding-agent-orchestrators-2026)
- [Best Multi-Agent Coding Tools (Nimbalyst)](https://nimbalyst.com/blog/best-multi-agent-coding-tools-2026/)
- [9 Open-Source Agent Orchestrators (Augment Code)](https://www.augmentcode.com/tools/open-source-agent-orchestrators)
- [Parallel coding agent tools, checked and sourced (Traycer)](https://traycer.ai/compare/best-parallel-coding-agent-tools)
- [Abralo vs Conductor, Claude Squad, Crystal, Vibe Kanban](https://abralo.com/alternatives)
- [AI Coding Agent Orchestrators Compared (Plyloft)](https://www.plyloft.com/blog/ai-coding-agent-orchestrators)
- [imbue-ai/sculptor on GitHub](https://github.com/imbue-ai/sculptor)
- [Superset vs Sculptor](https://superset.sh/compare/superset-vs-sculptor)
- [awesome-agent-orchestrators](https://github.com/andyrewlee/awesome-agent-orchestrators)
- [Background coding agents compared (TECHSY)](https://techsy.io/en/blog/background-coding-agents-compared)
- [Linear agent integrations](https://linear.app/integrations/agents)
- [Best cloud and background coding agents (agentpedia)](https://agentpedia.codes/blog/best-cloud-background-coding-agents-2026)
- [Beads: task graphs as agent memory (AgentPatterns)](https://agentpatterns.ai/agent-design/beads-task-graph-agent-memory/)
- [gastownhall/beads on GitHub](https://github.com/gastownhall/beads)
- [The Attention Bottleneck: Managing 10 AI Coding Agents (voxos.ai)](https://voxos.ai/blog/terminal-focus-routing-multiplexer/)
- [How to manage context switching with multiple AI agents (Every)](https://every.to/p/your-ai-agents-can-multitask-can-you)
- [Five parallel coding agents won't make you 5x faster (DEV)](https://dev.to/gabrielanhaia/five-parallel-coding-agents-wont-make-you-5x-faster-you-are-the-queue-4peo)
- [Code got cheap. Your attention didn't. (AgentConn)](https://agentconn.com/blog/oversight-budget-agent-fleet-2026/)
- [SQLite PRAGMA data_version](https://www.sqlite.org/pragma.html)
