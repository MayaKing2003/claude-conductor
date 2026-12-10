# Session History Design Document

Chosen proposal: A1 (`research/2026-12-09-proposals.md`).

## Current Context
- Every launch is a `sessions` row kept after it stops; checkpoints are immutable rows;
  handoffs keep `delivered_at` (`src/core/schema.ts:45-99`). History is only erased by
  `tam task delete` (`src/core/tasks.ts:183-211`).
- Nothing displays that history: the sidebar loads open tasks and live sessions only
  (`src/sidebar/model.ts:28-51`); `tam session list --all` is one flat line per session
  (`src/cli/sessions.ts:80-103`); checkpoints and past handoffs have no viewer.
- Gap: you can't see ended sessions next to live ones, or what a task (and its subtasks)
  went through over time.

## Requirements

### Functional Requirements
- `tam history <task>`: one chronological timeline for a task and all its descendants:
  task created, each session started / ended (duration, exit reason) or live (status),
  each checkpoint (first completed item + first next step), each handoff from a child
  (outcome + summary), closed/archived lifecycle state in the header.
  `--json` returns the structured history.
- `tam session list` text output shows the task title, status ("ended" for stopped),
  start time, and duration, so active and inactive sessions read side by side.
- Sidebar:
  - `a` toggles the filter between **active** (open tasks, as today) and **all** (closed
    and archived tasks too, dimmed, with their lifecycle as the badge).
  - `h` opens a history view of the selected task (same timeline, compact); `h`/Esc
    returns; ↑↓/j/k scroll.

### Non-Functional Requirements
- No schema change; read-only queries; the sidebar's 500 ms poll stays cheap (history is
  loaded only while the history view is open).

## Design Decisions

### 1. Merge at read time, no events table
Will build the timeline from existing rows because:
- all needed facts are already stored with timestamps;
- no migration and no new write paths in hooks.

### 2. Chronological, tagged with task id and depth
Children's events are interleaved by time and indented by depth, because a history is
read as "what happened when"; nesting by task alone hides how the parent and child overlapped.

## Technical Design

### 1. Core Components
```ts
// src/core/history.ts
export interface TaskHistory {
  task: Task;
  sessions: Session[];        // oldest first
  checkpoints: Checkpoint[];  // oldest first, all of them
  handoffs: Handoff[];        // handoffs this task submitted to its parent
  children: TaskHistory[];
}
export type HistoryKind = "created" | "session-start" | "session-end" | "live" | "checkpoint" | "handoff";
export interface HistoryEntry {
  at: string; taskId: number; depth: number; kind: HistoryKind; text: string;
}
export function getTaskHistory(db: Db, taskId: number): TaskHistory;
export function historyEntries(h: TaskHistory): HistoryEntry[];  // sorted by `at`, stable
export function formatDuration(fromIso: string, toIso: string): string; // "5m", "1h 12m", "40s"
```

### 2. Data Models
- `TaskRow` (sidebar) gains nothing for this plan; the filter is a `loadRows` option:
  `loadRows(db, { all?: boolean })`.

### 3. Integration Points
- `SidebarProps` gains `history?: (taskId: number) => HistoryEntry[]` and `load` becomes
  `load: (filter: { all: boolean }) => Row[]`.
- `src/sidebar/index.ts` wires `history` to `historyEntries(getTaskHistory(db, id))`.

### 4. Files Changed
- `src/core/history.ts` (new)
- `src/core/index.ts` (export list, lines 7-22)
- `src/cli/sessions.ts` (session list text, lines 80-103; new `history` command)
- `src/sidebar/model.ts` (`loadRows`, lines 27-51; lifecycle badge, lines 58-74)
- `src/sidebar/App.tsx` (props 6-17, state/input 21-63, view 65-111)
- `src/sidebar/index.ts` (load/history wiring, lines 28-51)
- `test/history.test.ts` (new), `test/sidebar.test.tsx` (new cases)

## Implementation Plan
1. Core: `getTaskHistory` (recursive over `listTasks({parentTaskId, all lifecycles})`),
   `historyEntries`, `formatDuration`.
2. CLI: `tam history <task>`; richer `session list` lines.
3. Sidebar: filter toggle, dimmed non-open rows with lifecycle badge, history view.

## Testing Strategy

### Unit Tests
- `getTaskHistory` includes ended + live sessions, all checkpoints, child handoffs, and
  grandchildren.
- `historyEntries` order is chronological; child entries carry depth 1; a live session
  yields a "live" entry, an ended one a "session-end" with duration and reason.
- `formatDuration`: seconds, minutes, hours.
- Sidebar: `a` shows a closed task with "closed" badge; `h` shows history entries and
  `h` again returns to the list.

### Integration Tests
- `tam history 1` on a temp repo with a parent, a child, a checkpoint and a handoff:
  text contains each kind; `--json` has `children[0].handoffs[0]`.

## Known Limitations
- The conversation text is not stored; if Claude Code deletes a transcript, history still
  shows sessions and checkpoints but not what was said.
- `tam task delete` still erases the task's history (by design).
