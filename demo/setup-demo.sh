#!/usr/bin/env bash
# Create a small sandbox repo for the tam demo.
# Usage: demo/setup-demo.sh <new-directory>
set -euo pipefail
DIR="${1:?usage: demo/setup-demo.sh <new-directory>}"
[ -e "$DIR" ] && { echo "refusing: $DIR already exists" >&2; exit 1; }
TAM="node $(cd "$(dirname "$0")/.." && pwd)/bin/tam.mjs"

mkdir -p "$DIR" && cd "$DIR"
git init -q -b main .
cat > calc.mjs <<'JS'
// A tiny calculator library for the tam demo.
export const add = (a, b) => a + b;
export const sub = (a, b) => a - b;
JS
cat > README.md <<'MD'
# calc
A tiny calculator library (tam demo sandbox).
MD
git add . && git -c user.email=demo@example.com -c user.name=demo commit -q -m "calc: add, sub"

$TAM goal add "Calculator v1" >/dev/null
$TAM task add "Add multiply and divide" \
  -i "Add mul(a, b) and div(a, b) to calc.mjs. div must throw on division by zero." >/dev/null
$TAM task add "Document the API" -i "Describe every exported function in README.md." >/dev/null
echo "Demo repo ready: $DIR"
$TAM list
cat <<MSG

Next (run \`npm link\` in claude-conductor once, so \`tam\` works inside tmux panes too):
  cd $DIR
  export TAM_AGENT_CMD="claude --permission-mode default"   # so permission prompts show "needs you"
  tam ui
MSG
