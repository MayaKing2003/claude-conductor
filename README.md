# Claude Conductor — terminal agent task manager

Organizes Claude Code sessions around persistent goals and tasks: an Ink sidebar in tmux
shows which session is working or needs you, structured checkpoints let any new session
resume a task, and agents can delegate child tasks into separate git worktrees whose
results arrive in the parent's next prompt.

> Rewrite in progress. The earlier web-dashboard prototype is preserved at tag
> `v0-web-dashboard`. Backlog: https://github.com/users/MayaKing2003/projects/1

## Layout

```
bin/tam.mjs     CLI entry point (runs TypeScript via tsx, no build step)
src/core/       database, task/session operations, worktrees, context briefs
src/cli/        `tam` commands (Commander)
src/hooks/      Claude Code hook handlers
src/mcp/        MCP server with agent-facing tools
src/sidebar/    Ink sidebar
test/           Vitest tests
```

## Development

```bash
npm install
npm run tam -- --help
npm run check      # lint (Biome) + typecheck (tsc) + tests (Vitest)
```

Requires Node 20+, git, and tmux (`brew install tmux`).
