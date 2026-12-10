# "The Task Remembers" Design Document

Chosen proposal: B1 (`research/2026-12-09-proposals.md`). Builds on plan 1 (history).

## Current Context
- tam's unique pieces: checkpoints that seed every new session's brief
  (`src/core/brief.ts:90-129`) and agent-initiated delegation with handoffs into the
  parent's next prompt (`src/hooks/index.ts:84-101`).
- The README leads with the sidebar (`README.md:3-14`), which is what similar tools also
  have. The record that survives sessions is invisible to the user except through an agent.

## Requirements

### Functional Requirements
- `tam recap <task>` prints a deterministic Markdown summary of the task's whole record,
  ready to paste into a PR description or standup:
  - title, goal, session count, total agent time, branch @ latest commit;
  - **Done**: completed items across all checkpoints, de-duplicated, oldest first;
  - **Decisions**: across all checkpoints, de-duplicated;
  - **Verification**: from the latest checkpoint;
  - **Subtasks**: each child with its latest handoff (outcome, branch @ commit, summary)
    or its state if it hasn't reported;
  - **Open**: latest blockers and next steps.
  - `--json` returns `{ markdown }`.
- The sidebar shows each task's next step (first `nextSteps` item of its latest
  checkpoint) as a dim line under its title, so what every task will do next is visible.
- README rewritten to lead with "agents come and go; the task keeps the thread", with a
  short "How tam is different" section. DEMO gets a recap step.

### Non-Functional Requirements
- No LLM calls; output stable for the same DB contents.

## Design Decisions

### 1. Recap built from plan 1's `getTaskHistory`
Reuses the one recursive loader; recap is a pure function of `TaskHistory` + goal.

### 2. Next step inline in the sidebar (not only in a detail pane)
It's the visible proof that the task carries state across sessions; one dim line per task
with a checkpoint.

## Technical Design

### 1. Core Components
```ts
// src/core/recap.ts
export function buildRecap(db: Db, taskId: number): string;        // markdown
export function recapFromHistory(h: TaskHistory, goal: Goal): string;
```

### 2. Data Models
- `TaskRow.nextStep: string | null` in `src/sidebar/model.ts`.

### 3. Integration Points
- CLI `tam recap <task>` in `src/cli/tasks.ts`.

### 4. Files Changed
- `src/core/recap.ts` (new); `src/core/index.ts` (exports, lines 7-22)
- `src/cli/tasks.ts` (new command near `task show`, lines 146-162)
- `src/sidebar/model.ts` (`TaskRow`, lines 17-24; `loadRows`, 28-51)
- `src/sidebar/App.tsx` (`TaskLine`, lines 93-111)
- `README.md` (intro 1-14, commands 34-51); `demo/DEMO.md` (script table 25-38)
- `test/recap.test.ts` (new); `test/sidebar.test.tsx` (next-step case)

## Implementation Plan
1. `recapFromHistory` + `buildRecap`, unit tests.
2. `tam recap` command.
3. Sidebar next-step line.
4. README + DEMO.

## Testing Strategy

### Unit Tests
- Recap of a task with two checkpoints (overlapping completed items) lists each item once,
  oldest first; verification and next steps come from the latest checkpoint only.
- Child with a handoff shows outcome + summary; child without shows its state.
- Task with no checkpoints says so instead of empty sections.
- Sidebar row shows "→ <next step>" for a task with a checkpoint, nothing otherwise.

### Integration Tests
- `tam recap 1 --json` returns `{markdown}` starting with `## `.
