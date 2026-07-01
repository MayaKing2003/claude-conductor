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
for c in run-conductor stop-conductor conductor-goal conductor-goals \
         conductor-section conductor-suggest conductor-changes conductor-delete \
         conductor-close conductor-save conductor-subtask conductor-subtasks \
         conductor-sync conductor-integrate conductor-stage conductor-watch; do
  [ -f "$SRC/$c.md" ] || continue
  ln -sf "$SRC/$c.md" "$DEST/$c.md"
done
echo "linked conductor slash commands into $DEST"
# Drop any commands that were removed in a refactor (stale symlinks).
for c in conductor-subtask-save conductor-changes-old; do rm -f "$DEST/$c.md"; done


# Install the SessionEnd (auto-save on terminate) + PreToolUse (Plan-stage read-only
# guard) hooks into the Claude Code settings, preserving anything already there.
node "$REPO_ROOT/scripts/install-hooks.mjs" "$REPO_ROOT" "${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}"

echo
echo "Done. Conductor slash commands + hooks are installed for any Claude Code session."
