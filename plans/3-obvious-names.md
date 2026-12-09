# Obvious Names and Commands Design Document

Chosen proposal: C1 (`research/2026-12-09-proposals.md`).

## Current Context
- Top level mixes verbs and nouns; `start`, `switch`, `resume` overlap; `list` duplicates
  `task list`; statuses say "no session"/"stopped" (`src/cli/*.ts`,
  `src/sidebar/model.ts:59-74`). Research §3.

## Requirements

### Functional Requirements
| New | Does | Old name (kept, hidden) |
|---|---|---|
| `tam` (no args) | open the workspace | `tam ui` (kept, visible) |
| `tam new <title> [-i] [-p] [-g]` | create a task | `tam task add` |
| `tam open <task> [--fresh] [--background]` | show its agent; if none, continue the last conversation, else start from the brief. `--fresh`: new conversation from the brief. `--background`: launch without bringing it into view | `start` (= `open --background --fresh`-ish), `switch -s`, `resume`, `resume --new` |
| `tam list [-a]` | tasks | `task list` |
| `tam show / history / recap <task>` | details / timeline / summary | `task show` |
| `tam done <task> [-f]` | close a task | `task close` |
| `tam sessions [-a] [-t]` | sessions | `session list` |
| `tam goal new <title>`, `tam goal list` | goals | `goal add` |
- Plain-English statuses everywhere a person reads them: needs you · working · idle ·
  starting · no agent · ended (DB values and `--json` unchanged).
- `tam --help` groups commands: Everyday, Tasks & goals, More.
- Hints and docs point at the new names (`tam open 3`, not `tam start 3`).

### Non-Functional Requirements
- Every old command keeps working (scripts, demo rehearsal).

## Design Decisions

### 1. Hidden aliases instead of removal
Old names are registered as hidden commands calling the same actions, so nothing breaks
and help stays short.

### 2. `open` launch semantics
`open` = `openTask(..., start: "resume")`. `--fresh` = old `resume --new` (CONFLICT if a
live session exists). `--background` = old `start` behaviour (launch, don't switch view);
combined with `--fresh` it never resumes, otherwise it resumes the last conversation.

## Technical Design

### 4. Files Changed
- `src/cli/index.ts` (program description + default action + help groups, lines 9-21)
- `src/cli/sessions.ts` (`start`/`switch`/`resume` → `open` + aliases, lines 15-103)
- `src/cli/tasks.ts` (`new`, `done`, `show`, `goal new`, help groups, lines 89-202;
  `[no session]` text, line 51)
- `src/cli/ui.ts` (export the ui action for the default command, lines 5-21)
- `src/core/switch.ts` (hint text, line 68); `src/core/sql.ts` hint (line 14) unchanged
- `src/core/tasks.ts` / `src/core/sessions.ts` hint texts mentioning old commands
  (`sessions.ts:57`, `tasks.ts:37`, etc.)
- `src/sidebar/model.ts` badge text (lines 59-74)
- `README.md` command table; `demo/DEMO.md`; `demo/rehearse.sh` (lines 45, 67, 81)
- Tests: `test/cli-tasks.test.ts`, `test/workspace.test.ts:116`, `test/sidebar.test.tsx`
  (badge text), new `test/cli-names.test.ts`

## Implementation Plan
1. Refactor actions into named functions so new names and aliases share them.
2. Register new commands + hidden aliases + help groups + default action.
3. Status wording; hints; docs; tests.

## Testing Strategy

### Unit / CLI Tests
- `tam new "x"` creates a task; `tam done 1` closes; `tam show 1` matches `task show 1`.
- `tam goal new g` creates a goal; `goal add` still works.
- `tam sessions --json` equals `session list --json`.
- `tam open 1 --background` launches (fake agent); `tam open 1` on a live task reports
  showing it; old `start`, `switch`, `resume` still work (existing tests).
- `tam --help` lists `open`, `new`, `done` and not `start`/`switch`/`resume`.
- Unknown command still errors (default action must not swallow it).
