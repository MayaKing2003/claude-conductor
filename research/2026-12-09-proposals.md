# Solution Proposals (4 requests)

Research source: `research/2026-12-09-history-naming-ui.md` (§1 data model, §2 read APIs,
§3 CLI, §4 sidebar, §6 positioning).

---

## A. See active and inactive sessions, and keep their history (incl. subtasks)

Context: everything except the conversation itself already persists (§1): stopped
sessions, immutable checkpoints, handoffs with `delivered_at`. Nothing displays it (§2, §4):
the sidebar loads only open tasks + live sessions (`src/sidebar/model.ts:28-51`). The
conversation lives only in Claude Code's transcript file (`sessions.transcript_path`),
which Claude Code may clean up.

Proposal A1 — History views over the existing data (recommended)
- Overview: add `getTaskHistory(db, taskId)` in core that merges sessions, checkpoints
  and handoffs into one time-ordered timeline, recursing into child tasks. Show it with
  `tam history <task>` and a sidebar history view (key `h`); the sidebar gets a filter
  (key `a`) that cycles active → all (closed/archived tasks and ended sessions shown dimmed).
- Key changes: `src/core/history.ts` (new), `src/cli/` new command, `src/sidebar/model.ts`
  (`loadRows` takes a filter, adds latest-session info for non-live tasks), `App.tsx`.
- Trade-offs: no schema change, cheap. The conversation text itself is not saved, so if the
  transcript is gone, history shows what was done (checkpoints) but not what was said.
- Validation: unit tests on `getTaskHistory` ordering and child recursion; sidebar frame
  tests for the filter and history view; CLI text/JSON test.
- Open questions: should ended sessions show as separate rows, or only inside a task's
  history? (Proposed: only inside history; rows stay one per task.)

Proposal A2 — A1 plus a saved per-session record
- Overview: A1, plus migration 3 adding `sessions.first_prompt`, `last_reply`,
  `prompt_count`, `tool_count`. Filled from hook events (UserPromptSubmit carries the
  prompt; Stop's transcript gives the last reply) so a session's gist survives the
  transcript being deleted.
- Key changes: `schema.ts` migration, `sessions.ts` setters, `hooks/index.ts`, plus A1.
- Trade-offs: more truthful history; adds hook work on every prompt (small) and stores
  prompt text in the DB (it's already local, inside `.git`).
- Validation: hook tests feeding fake events; migration test.
- Open questions: how much of the reply to keep (proposed: first 500 chars).

---

## B. Differentiate it further from similar tools

Context (§6): similar tools (claude-squad, Conductor, vibe-kanban, etc.) mostly do
"parallel agents in worktrees + status". tam's edge is that the *task* is the unit, not
the session: checkpoints carry state between sessions, and agents themselves delegate and
hand back results.

Proposal B1 — "The task remembers": lean into the record (recommended)
- Overview: make the cross-session record the headline. Builds on A: history view, plus
  `tam recap <task>` that turns checkpoints + handoffs + commits into a Markdown summary
  ready to paste into a PR description or standup (no LLM call, deterministic). Sidebar
  shows each task's "next step" from its last checkpoint under the title. README rewritten
  around "agents come and go, the task keeps the thread".
- Key changes: `src/core/recap.ts`, CLI command, sidebar detail line, README.
- Trade-offs: small and compounds with A and D; doesn't add a new capability class.
- Validation: recap snapshot test on a seeded task with children.

Proposal B2 — Delegation tree as the centerpiece
- Overview: show the agent tree explicitly: handoff badges in the sidebar (child
  reported back / delivered / blocked), `tam merge <child>` to merge a child's branch and
  close it, and a "needs you" jump key that cycles waiting agents across the tree.
- Key changes: `model.ts` handoff state, `App.tsx`, new `src/core/merge.ts` (git merge in
  the parent's worktree), CLI.
- Trade-offs: more distinctive mechanically; merge touches git state (conflicts, dirty
  trees) and is riskier to get right this late.
- Validation: worktree tests for merge (clean, conflict, dirty); sidebar badge tests.

---

## C. Make names and commands more obvious

Context (§3): verbs and nouns mixed at top level; `start`/`switch`/`resume` overlap;
`list` = `task list`; statuses like "no session"; package called claude-conductor.

Proposal C1 — One obvious verb per action, old names kept as hidden aliases (recommended)
- Overview:
  - `tam` (no args) → opens the workspace (`ui` still works).
  - `tam open <task>` replaces start/switch/resume: shows it if live, else continues the
    last conversation, else starts from the brief. `--fresh` = old `resume --new`.
  - `tam new "<title>"` creates a task (old `task add`); `tam new --goal "<title>"` a goal.
  - `tam done <task>` (close), `tam show <task>`, `tam history <task>`, `tam recap <task>`.
  - Statuses read as plain English: needs you · working · idle · starting · no agent ·
    ended.
  - `tam --help` grouped into sections (Everyday / Tasks / Sessions / Advanced).
- Key changes: `src/cli/*.ts`, `model.ts` badge text, README, DEMO, tests that pin text.
- Trade-offs: friendlier; two names for some things during transition (aliases hidden).
- Validation: CLI tests for each new command and each alias.

Proposal C2 — Strict noun-verb scheme
- Overview: `tam task new|open|done|history`, `tam goal new|list`, `tam session list`;
  remove top-level shortcuts except `tam ui`.
- Trade-offs: consistent and discoverable via `--help` per noun, but more typing for the
  most common actions, and the demo flow gets longer.

---

## D. A more modern, less basic look

Context (§4): single column of plain `Text`, 34 cols, no borders/sections/detail.

Proposal D1 — Restyled sidebar + colored CLI output (recommended)
- Overview: header card (rounded border) with repo name and counts
  (`2 working · 1 needs you`); goal headers with progress (`3/5 done`); tree connectors
  (`├─ └─`) for subtasks; status dots in color; full-width highlight bar on the selected
  row; a detail card at the bottom for the selected task (status + age, branch, next step
  from last checkpoint); a key-hint bar. CLI text output gets the same symbols and color via
  `node:util` `styleText`, off when not a TTY or `NO_COLOR` is set. Sidebar widens to 38.
- Key changes: `App.tsx` (split into components), `model.ts`, `workspace.ts:13`, new
  `src/cli/style.ts`, CLI formatters.
- Trade-offs: all within Ink; frame-text tests need updating.
- Validation: frame tests; a visual check in a real tmux via `demo/rehearse.sh` captures.

Proposal D2 — D1 plus a themed tmux workspace
- Overview: D1, plus tmux styling for the workspace session only: pane borders labelled
  with the task title and status (`pane-border-format`), a themed status line showing
  "N need you", and a dim inactive pane.
- Trade-offs: makes the whole window feel like one app; tmux option handling across tmux
  versions needs care; touches the user's tmux view (scoped to the tam session).
