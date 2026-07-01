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
for c in run-conductor stop-conductor conductor-goal conductor-goals conductor-close \
         conductor-subtask conductor-subtasks conductor-subtask-save conductor-sync \
         conductor-integrate conductor-stage conductor-watch; do
  ln -sf "$SRC/$c.md" "$DEST/$c.md"
  echo "linked  $DEST/$c.md  ->  $SRC/$c.md"
done


# Install the SessionEnd (auto-save on terminate) + PreToolUse (Plan-stage read-only
# guard) hooks into the Claude Code settings, preserving anything already there.
node "$REPO_ROOT/scripts/install-hooks.mjs" "$REPO_ROOT" "${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}"

echo
echo "Done. Conductor slash commands + hooks are installed for any Claude Code session."
