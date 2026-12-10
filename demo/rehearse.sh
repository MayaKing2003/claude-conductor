#!/usr/bin/env bash
# Drive the whole demo with real Claude Code on a private tmux server and save a text
# capture of the workspace after each step (demo/captures/). Uses real model calls.
# Usage: demo/rehearse.sh <new-directory>
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${1:?usage: demo/rehearse.sh <new-directory>}"
OUT="$HERE/captures"
"$HERE/setup-demo.sh" "$DIR" >/dev/null || exit 1
cd "$DIR"
mkdir -p "$OUT"

export TAM_TMUX_SOCKET=tam-rehearsal
export TAM_AGENT_CMD="claude --permission-mode default"
tam() { node "$HERE/../bin/tam.mjs" "$@"; }
tx() { tmux -L "$TAM_TMUX_SOCKET" "$@"; }
q() { sqlite3 .git/tam/tam.db "$1"; }
status_of() { q "select status from sessions where task_id=$1 and status<>'stopped'"; }
wait_status() { # task status timeout
  for _ in $(seq 1 "$3"); do [ "$(status_of "$1")" = "$2" ] && return 0; sleep 1; done
  echo "  (timed out waiting for task $1 to be $2; it is '$(status_of "$1")')"
}
type_in() { tx send-keys -t "$1" -l "$2"; sleep 1; tx send-keys -t "$1" Enter; }
snap() { # name
  local f="$OUT/$1.txt"
  { echo "=== $1"; tx capture-pane -p -t "$NAME:main.0"; echo "--- right pane"; tx capture-pane -p -t "$(right_pane)" | tail -25; } >"$f"
  echo "  saved $f"
}
# Approve permission prompts (parent or its children) until `cond` holds and task 1 is idle.
drive() { # timeout cond...
  local timeout=$1; shift
  for _ in $(seq 1 "$timeout"); do
    for pane in $(q "select s.tmux_pane from sessions s join tasks t on t.id=s.task_id where s.status='waiting' and (t.id=1 or t.parent_task_id=1)"); do
      tx send-keys -t "$pane" Enter; sleep 1
    done
    if eval "$@" && [ "$(status_of 1)" = idle ]; then return 0; fi
    sleep 1
  done
  echo "  (timed out: $*)"
}
right_pane() { tx list-panes -t "$NAME:main" -F '#{pane_id} #{@tam_role}' | awk '$2!="sidebar"{print $1}'; }
sidebar_pane() { tx list-panes -t "$NAME:main" -F '#{pane_id} #{@tam_role}' | awk '$2=="sidebar"{print $1}'; }

echo "1. tam ui: sidebar + home shell"
NAME=$(tam ui --no-attach)
tx resize-window -t "$NAME:main" -x 160 -y 45 2>/dev/null
sleep 3; snap 01-workspace

echo "2. Enter on task #1 in the sidebar starts its agent"
tx send-keys -t "$(sidebar_pane)" Enter
sleep 6; tx send-keys -t "$(right_pane)" Down Enter   # trust prompt (new folder)
wait_status 1 idle 30; snap 02-agent-started

echo "3. ask for work that needs a permission prompt -> 'needs you'"
type_in "$(right_pane)" "Implement this task now: edit calc.mjs, check it works with a quick node one-liner, then commit."
wait_status 1 waiting 90; sleep 2; snap 03-needs-you
drive 180 '[ -n "$(git log --oneline -1 --grep=mul -i)" ]'; snap 04-implemented

echo "4. save a checkpoint, then kill the agent pane"
type_in "$(right_pane)" "Save a tam checkpoint of this task. The next step is adding a proper test file for mul and div."
sleep 3; drive 120 '[ "$(q "select count(*) from checkpoints where task_id=1")" -ge 1 ]'
snap 05-checkpoint-saved
tx kill-pane -t "$(right_pane)"
sleep 4; snap 06-pane-killed

echo "5. tam open --fresh: a fresh session restates the saved progress"
tam open 1 --fresh >/dev/null
wait_status 1 idle 40
type_in "$(right_pane)" "Without calling tools: what's done on this task and what's next?"
sleep 3; wait_status 1 idle 90; snap 07-resumed

echo "6. delegate a subtask to a child agent"
type_in "$(right_pane)" "Use delegate_task to have a child agent add calc.test.mjs (node:assert) covering mul and div, including division by zero. It should run the tests, commit, and submit_handoff. Don't wait for it."
drive 300 '[ "$(q "select count(*) from handoffs")" -ge 1 ]'
snap 08-child-handed-off

echo "7. the parent's next prompt receives the child's result"
type_in "$(right_pane)" "Any update on the subtask?"
sleep 3; drive 120 'true'; snap 09-handoff-delivered

echo "--- final state"; tam list
q "select child_task_id, outcome, git_branch, delivered_at is not null from handoffs"
tx kill-server
echo "Captures in $OUT"
