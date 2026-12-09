# Modern Look Design Document

Chosen proposal: D1 (`research/2026-12-09-proposals.md`). After plans 1-3.

## Current Context
- Sidebar: plain stacked `Text`, `›` + inverse selection, bold goal titles, one-line
  footer (`src/sidebar/App.tsx:67-111`); width 34 (`src/core/workspace.ts:13`).
- CLI text output has no color or structure beyond indentation (`src/cli/tasks.ts:50-75`).

## Requirements

### Functional Requirements
- Sidebar (width 38):
  - Header card (round border): `tam · <repo>` and live counts
    (`! 1 needs you · ● 2 working · ○ 1 idle`), red accent when anything needs you.
  - Goal headers in caps-free bold accent color with progress `done/total` (closed vs.
    open+closed, archived excluded) right-aligned.
  - Subtask tree connectors (`├─`, `└─`, `│ `) computed in the model.
  - Selected row as a full-width highlight bar (background color), pane-in-view marker `▶`.
  - Status shown as colored symbol + word, right-aligned.
  - Detail card (round border) under the list for the selected task: status + how long,
    session count, branch, last checkpoint age, unread handoffs.
  - Key bar at the bottom with keys highlighted: `⏎ open  h history  a all  ↑↓`.
  - History view styled to match (title bar, symbols per entry kind, dim timestamps).
- CLI: `tam list`, `history`, `sessions`, `show` use the same symbols and colors; color
  only when stdout is a TTY and `NO_COLOR` is unset (so tests and pipes get plain text).

### Non-Functional Requirements
- Works in 256-color and basic 16-color terminals (named colors only).

## Design Decisions

### 1. Stay in Ink, compute layout facts in the model
Tree guides, progress and counts are computed in `model.ts` (pure, testable); `App.tsx`
only renders.

### 2. Raw ANSI helper for the CLI
A ~20-line `src/cli/style.ts` (bold/dim/colors, gated on TTY + NO_COLOR) instead of a
dependency.

## Technical Design

### 2. Data Models
```ts
interface GoalRow { kind: "goal"; key; goalId; title; done: number; total: number }
interface TaskRow { …; guide: string /* "├─ " etc. */; sessionCount: number;
  since: string | null /* live session start or last end */; checkpointAt: string | null;
  unreadHandoffs: number }
```

### 4. Files Changed
- `src/sidebar/model.ts` (rows + badge, whole file)
- `src/sidebar/App.tsx` (whole file; split into Header, GoalLine, TaskLine, Detail,
  HistoryView, KeyBar)
- `src/core/workspace.ts` (`SIDEBAR_WIDTH`, line 13)
- `src/cli/style.ts` (new); `src/cli/tasks.ts` (`taskLine`/`formatTree`, lines 50-75);
  `src/cli/sessions.ts` (list + history text)
- `test/sidebar.test.tsx`, `test/cli-tasks.test.ts` (text expectations)
- `demo/captures/*` regenerated only if a rehearsal is run (not required)

## Implementation Plan
1. Model additions (guide, progress, counts, detail facts) + tests.
2. Sidebar components and styling.
3. CLI style helper and formatters.
4. Visual check in a real tmux pane (capture-pane) at 38 cols.

## Testing Strategy
- Model: guides for nested children (last vs. not-last), goal progress counts.
- App frames: header counts, detail card shows branch / sessions, key bar present.
- CLI: plain output when not a TTY (no `\x1b[`), tree uses `├─`.
