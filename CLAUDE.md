# Tandem (command `tandem`, alias `tam`)

A terminal tool that organizes coding-agent sessions (Claude Code first, then Codex, then
Gemini) around goals and tasks: a tmux sidebar with live status, checkpoints any new
session resumes from, and delegation to child agents in their own git worktrees whose
results reach the parent without copying. Local only: no server, no model API calls.

## Commands
- `npm run check`: lint (biome) + typecheck (tsc) + tests (vitest). Must pass before
  every commit.
- `npm test -- test/<file>`: one test file. `npm run format`: fix formatting.
- `node bin/tam.mjs <command>`: run the CLI from source (tsx, no build step).
- Internal names kept from before the rename to Tandem, on purpose: the data folder
  `<git dir>/tam/`, worktrees in `.tam/`, `TAM_*` environment variables, and the
  `@tam_workspace` tmux option. Renaming them would strand existing projects.

## Layout
- `src/core/`: all logic, shared by every interface. `db.ts` + `schema.ts` (SQLite in
  `<git common dir>/tam/tam.db`, ordered migrations), `tasks.ts`, `sessions.ts`,
  `checkpoints.ts`, `handoffs.ts`, `launch.ts` (starts an agent in a hidden tmux pane
  with per-session hook settings and MCP config), `agents.ts` (Codex/Gemini launch),
  `delegate.ts` + `worktree.ts` (child tasks), `chains.ts` (tasks that wait for others),
  `land.ts` (merge a child's branch), `verify.ts`, `history.ts`, `recap.ts`, `why.ts`,
  `workspace.ts` + `tmux.ts` + `switch.ts` (tmux layout and focus), `brief.ts` (the
  context a new session gets), `drift.ts` (checkpoint nudges, automatic snapshots),
  `steps.ts` + `flows.ts` (skills run by hand or in a row), `skills.ts` (bundled and
  user skills), `config.ts` (settings), `leases.ts` + `chunks.ts` (who may write which
  part of a file), `style.ts` (the style guide), `bugs.ts` (the bug log), `rollover.ts`
  (fresh session before the context fills).
- `src/hooks/`: Claude Code hook handlers (`tandem hook <Event>`): status, brief, handoff
  delivery.
- `src/mcp/`: agent-facing MCP tools (one server per agent session).
- `src/cli/`: Commander commands. `src/sidebar/`: Ink UI (`model.ts` builds rows,
  `App.tsx` renders and handles keys). `src/demo/`: `tam demo` sample projects.
- `test/`: vitest; `test/fixtures/fake-agent.mjs` stands in for an agent.
- `research/` (dated research and proposals) and `plans/` (numbered design docs).

## Rules
- Tests never touch the user's tmux server: set `TAM_TMUX_SOCKET` to a private socket.
- Tests never start a real agent: use `TAM_AGENT_CMD` with the fake agent.
- Hooks never block or break the agent: catch, log to `hooks.log`, exit 0.
- Nothing is installed globally; every launch is configured on the command line.
- Schema changes append a new migration; never edit a shipped one.
- Errors are `TamError(code, message, hint)` so the CLI, MCP and hooks share one shape.
- Match the existing patterns; keep comments for the non-obvious parts only.
- Work on one branch per task (`<id>-<slug>`); never merge to main without the user.
