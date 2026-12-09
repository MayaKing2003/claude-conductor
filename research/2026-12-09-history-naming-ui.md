# Research: session history, naming/commands, sidebar look, positioning

Query: how tam currently stores and shows sessions (live and ended) and subtasks; what the
command and naming surface looks like; how the sidebar renders; and what tam currently
claims sets it apart. Documents the code as of `2f5a1e9` (branch `fix-tam-on-path`).

## Summary

tam already *persists* nearly all history: every launch is a `sessions` row that is never
deleted when it stops (only when its task is deleted), checkpoints are immutable rows, and
handoffs keep `delivered_at`. What doesn't exist is any way to *look at* it: the sidebar
loads only `open` tasks and only each task's live session (`src/sidebar/model.ts:28-51`),
`tam session list --all` prints one flat line per session (`src/cli/sessions.ts:80-103`),
and there is no command that lists checkpoints or handoffs at all. Closed/archived tasks are
reachable only via `tam list --all`. The CLI mixes verbs at the top level (`start`, `switch`,
`resume`, `list`, `ui`) with nouns (`goal`, `task`, `session`); several names overlap
(`list` = `task list`; `switch --start` ≈ `resume`). The sidebar is a single column of
plain `Text` rows with one-character badges, no borders, no detail view, and one key hint
line (`src/sidebar/App.tsx:67-90`). The README pitches three things: live sidebar status,
checkpoints-as-briefs, and delegation with handoffs into the parent's next prompt.

## 1. Data model and persistence

- Schema: `src/core/schema.ts:20-103`. Tables `goals`, `tasks`, `sessions`, `checkpoints`,
  `handoffs`; migration 2 adds `sessions.transcript_path` (`:101-102`). New migrations are
  appended to `MIGRATIONS` (rule at `:1-2`).
- Tasks: `lifecycle` ∈ open/closed/archived (`schema.ts:6,35`); `parent_task_id` makes
  the subtask tree (`:32`, `ON DELETE RESTRICT`); child tasks carry `branch`,
  `worktree_path`, `base_ref` (`:36-38`).
- Sessions: one row per launch (`schema.ts:45-62`). Statuses
  starting/working/waiting/idle/stopped/unknown (`:7-14`). Ended sessions keep
  `exit_reason`, `ended_at`; `transcript_path` points at Claude Code's JSONL conversation
  file. Unique partial index allows one non-stopped session per task (`:62`).
  `ON DELETE CASCADE` from tasks (`:50`).
- Checkpoints: immutable (trigger `schema.ts:82-85`), linked to `session_id`
  (`ON DELETE SET NULL`), lists stored as JSON arrays.
- Handoffs: child → parent, `delivered_at` set once delivered
  (`src/core/handoffs.ts:92-102`).
- Deletion is the only path that erases history: `deleteTask` deletes the task row and
  cascades sessions/checkpoints/handoffs (`src/core/tasks.ts:183-211`). Close/archive keep
  everything (`tasks.ts:139-167`).

## 2. Read APIs that exist today

- `listSessions(db, {taskId?, live?})` — ordered by `started_at` (`src/core/sessions.ts:116-126`).
- `getActiveSession`, `getLatestSession`, `findResumableConversation`
  (`sessions.ts:98-114,174-182`).
- `listCheckpoints(db, taskId, limit=20)` newest first (`src/core/checkpoints.ts:115-120`);
  `getLatestCheckpoint` (`:89-106`).
- `listHandoffs(db, parentTaskId, {unreadOnly=true})` (`src/core/handoffs.ts:74-86`).
- `listTasks(db, {goalId?, parentTaskId?, lifecycles?})` default open+closed
  (`src/core/tasks.ts:106-132`).
- `getTaskContext` assembles task, goal, parent, children (all lifecycles), latest
  checkpoint, pending handoffs, and the brief text (`src/core/brief.ts:28-51`).
  `formatCheckpoint` / `formatHandoff` render them as text (`brief.ts:55-88`).

None of these are surfaced as a per-task history; `listCheckpoints` and
`listHandoffs({unreadOnly:false})` have no CLI or sidebar caller (`grep` of `src/cli`,
`src/sidebar`).

## 3. CLI surface

Registered in `src/cli/index.ts:9-21`. Commands (`src/cli/tasks.ts`, `sessions.ts`, `ui.ts`):

| Command | Where |
|---|---|
| `tam goal add <title>`, `tam goal list` | `tasks.ts:90-108` |
| `tam task add <title> [-g] [-i] [-p]` | `tasks.ts:111-137` |
| `tam task list [-g] [-a]` and top-level `tam list` (same action) | `tasks.ts:138-145,194-201` |
| `tam task show <id>` | `tasks.ts:146-162` |
| `tam task close/archive/reopen <id> [-f]` | `tasks.ts:164-177` |
| `tam task delete <id> [-f]` | `tasks.ts:179-192` |
| `tam start <task>` | `sessions.ts:16-35` |
| `tam switch <task> [-s]` | `sessions.ts:37-51` |
| `tam resume <task> [-n]` | `sessions.ts:53-78` |
| `tam session list [-t] [-a]` | `sessions.ts:80-103` |
| `tam ui [--no-attach]`; hidden `sidebar`, `mcp`, `hook`, `session exited` | `ui.ts`, `hook.ts`, `sessions.ts:105-113` |

- All output goes through `action()` (`src/cli/output.ts:15-42`): `--json` prints data,
  otherwise a `text()` formatter. Errors print `error [CODE]: msg` + `hint`.
- Text formatting is plain: `taskLine` → `#id  title  [state]` (`tasks.ts:50-53`),
  goals as `Goal N: title` (`tasks.ts:65`), session lines `id  task #n  status  pane …`
  (`sessions.ts:96-99`). No color.
- Task ids are bare integers parsed by `parseId` (`output.ts:45-51`).
- Package name is `claude-conductor`, bin is `tam` (`package.json:2,6-8`); README title
  uses both (`README.md:1`). The sidebar title is `tam · <repo>` (`src/sidebar/index.ts:51`).
- MCP tool names: `get_task_context`, `save_checkpoint`, `delegate_task`, `submit_handoff`
  (`README.md:50-51`; `src/mcp/*.ts`).
- Tests that pin CLI text/flags: `test/cli-tasks.test.ts` (tree text, `--all`,
  lifecycle verbs, JSON errors), `test/resume.test.ts`, `test/workspace.test.ts`,
  `demo/rehearse.sh` and `demo/DEMO.md` (use `tam ui`, `tam resume 1 --new`, `tam list`).

## 4. Sidebar

- Entry `src/sidebar/index.ts:21-63`: opens DB, polls `loadRows` every 500 ms
  (`App.tsx:21,41-44`), reconciles dead panes every 2 s (`index.ts:19,28-38`), repaints on
  resize. Width fixed at `SIDEBAR_WIDTH = 34` columns (`src/core/workspace.ts:13`).
- Model `src/sidebar/model.ts`: `loadRows` returns goal rows and *open* task rows nested by
  parent (`:28-51`); `TaskRow.status` is the live session's status or null (`:22`).
  `badge()` maps status → text/color: `! needs you` red, `● working` green, `○ idle`
  yellow, `… starting` cyan, `? unknown`/`· no session` gray (`:59-74`).
- View `src/sidebar/App.tsx`: bold title, a red "N need you" line, goal titles bold,
  tasks as `›#id title  badge` with `inverse` on the selected row and `bold` for the pane in
  view (`:67-111`). Keys: ↑/↓/j/k move, Enter opens (`:46-63`). Footer hint
  `↑↓ move · ⏎ open/start` (`:87`). No borders, sections, detail pane, filtering, or
  ended sessions. Example rendering: `demo/captures/08-child-handed-off.txt:1-6`.
- Ink 8 + React 19 (`package.json:21-22`); `ink-testing-library` tests assert on frame
  text such as `"1 need you"`, `/#1 task 1.*● working/` (`test/sidebar.test.tsx:62-106`).

## 5. Session/agent flow (for history context)

- Launch: `launchSession` writes per-launch hook settings and MCP config and runs
  `claude --session-id … --settings … --mcp-config …` in a hidden tmux pane
  (`src/core/launch.ts:1-10`).
- Hooks update status and capture `session_id` / `transcript_path` on SessionStart and
  UserPromptSubmit (`src/hooks/index.ts:149-160`); SessionEnd → `endSession`
  (`:155-158`). Dead panes → "pane gone" (`src/core/switch.ts:88-98`).
- Resume uses the newest session whose transcript still exists
  (`sessions.ts:174-182`, `switch.ts:38-50`).
- Delegation: `delegateTask` creates a child task + worktree + session
  (`src/core/delegate.ts:32-62`); handoff injected on parent's next prompt
  (`src/hooks/index.ts:84-101`).

## 6. Current positioning

- README lead (`README.md:3-14`): sidebar with working/idle/needs-you, checkpoints with
  completed/decisions/verification/blockers/next steps + git state that seed any new
  session, agent-initiated delegation to a child in its own worktree with results in the
  parent's next prompt, no server/API key, SQLite in the git dir.
- DEMO "Functional vs. not yet" (`demo/DEMO.md:43-60`) lists gaps: no checkpoint view or
  handoff badge in the sidebar; no creating tasks from the sidebar; no Stop-hook snapshot.
- Project memory notes the intended unique angle: tasks outlive sessions (checkpoints as
  a resume contract) and agent-initiated delegation.
