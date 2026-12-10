# Refinement Design Document: efficiency and navigation

## Current Context (measured 2026-12-09, branch 6.4-modern-look)
- Sidebar `loadRows` runs every 500 ms and makes ~5 queries per task; at 300 tasks it
  takes **31 ms/call** (~6% of a core, continuously).
- `sessions` has no general `task_id` index (only a partial unique index on live rows), so
  per-task session lookups are `SCAN sessions` + temp B-tree sort; `handoffs` by child is
  `SCAN handoffs` (`EXPLAIN QUERY PLAN`).
- The sidebar spawns `tmux list-panes` every 500 ms (`inView`), plus reconcile +
  `ensureWorkspace` every 2 s, and re-renders every poll even when nothing changed.
- Every launch writes `<git dir>/tam/launch/<session>/{settings,mcp}.json`; nothing ever
  deletes them (unbounded growth).
- "idle for 1h" can't be shown honestly: no record of when the status last changed.
- `tam hook` runs ~80 ms per event (node alone: ~20 ms). Acceptable; not changed here.

## Research summary (what users want from agent managers)
- The human's attention is the bottleneck, not agent count; notifications should
  prioritize the agent that has waited **longest**, not the one that pinged last; people
  want one glanceable status per agent and a queue of agents blocked on them.
- Keyboard TUIs people like (lazygit, k9s) share: contextual key hints in a footer, a
  single `?` help, `/` filter, jump keys, all driven by one keymap table.
- Users ask for creating work without leaving the dashboard (kanban-style tools).

## Requirements
### Efficiency
1. Migration 3: index `sessions(task_id, started_at)`, index `handoffs(child_task_id)`,
   column `sessions.status_changed_at` (backfilled from `updated_at`), set only when the
   status actually changes.
2. `loadRows` uses a constant number of queries regardless of task count.
3. Sidebar skips reloading when `PRAGMA data_version` is unchanged (plus after its own
   writes, and a slow 15 s tick so durations stay current); skips re-rendering when the
   rows are identical; checks the pane in view with the 2 s tmux check, not every poll.
4. Launch config dirs are deleted when their session ends, and stale ones pruned when the
   sidebar starts.

### Navigation and ease of use
5. Attention queue: `n` jumps to the task that has been waiting on you longest; the
   header shows how long the oldest has waited; a terminal bell when a task newly needs
   you (`TAM_BELL=0` turns it off) so tmux flags the window.
6. One keymap table drives the footer, the `?` help overlay, and dispatch.
7. `/` filters tasks by title or id as you type; Esc clears.
8. `g` / `G` jump to first / last task.
9. Honest durations: "needs you for 4m", "idle for 2m" from `status_changed_at`.
10. `c` creates a task from the sidebar: inline title prompt; it goes in the selected
    task's goal (subtask with `C`).

## Files Changed
- `src/core/schema.ts` (migration 3), `src/core/sessions.ts` (status_changed_at,
  setters), `src/core/types.ts` (Session field), `src/core/launch.ts` (config cleanup)
- `src/sidebar/model.ts` (bulk loader), `src/sidebar/index.ts` (data_version, tmux
  cadence, cleanup), `src/sidebar/App.tsx` (keymap, help, filter, jump, create, bell)
- `src/cli/sessions.ts` (`session exited` cleans its launch dir)
- Tests: `test/refine.test.tsx` (new), adjustments where text changes.

## Testing Strategy
- loadRows equals the previous output on a seeded DB, and its query count is constant
  (count `prepare` calls for 10 vs 100 tasks).
- data_version: no reload when unchanged; reload after another connection writes.
- status_changed_at changes only on real status changes.
- Launch dir removed on `session exited`; prune removes dirs of stopped sessions only.
- App: `n` selects the oldest waiting task; `?` shows every key; `/` filters; `g`/`G`;
  `c` + title + Enter calls `create`; bell written when waiting count rises.
- Benchmark rerun: loadRows at 300 tasks.
