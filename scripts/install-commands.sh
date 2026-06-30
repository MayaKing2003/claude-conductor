#!/usr/bin/env bash
# Install Claude Conductor's slash commands globally by symlinking them from this
# clone into ~/.claude/commands/, so they work from any directory / any session.
#
# Re-running is safe (idempotent). The symlinks point back into THIS clone, so
# `git pull` updates the live commands with no further steps. No paths are
# hardcoded — the clone location is derived from this script's own path, so the
# result is identical for everyone regardless of where they cloned the repo.
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SRC="$REPO_ROOT/.claude/commands"
DEST="${CLAUDE_COMMANDS_DIR:-$HOME/.claude/commands}"

mkdir -p "$DEST"
for c in run-conductor stop-conductor conductor-goal conductor-goals conductor-open \
         conductor-subtask conductor-subtasks conductor-subtask-save conductor-subtask-close conductor-sync \
         conductor-integrate conductor-changes conductor-stage; do
  ln -sf "$SRC/$c.md" "$DEST/$c.md"
  echo "linked  $DEST/$c.md  ->  $SRC/$c.md"
done

echo
echo "Done. /run-conductor, /stop-conductor, /conductor-goal and /conductor-subtask"
echo "are now available in any Claude Code session."
