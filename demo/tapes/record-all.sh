#!/bin/sh
# Re-records the full tour and every clip (from the repo root): sh demo/tapes/record-all.sh
set -e
cd "$(dirname "$0")/../.."
mkdir -p demo/media/clips
vhs demo/tapes/halfway.tape
for t in demo/tapes/clips/*.tape; do vhs "$t"; done
