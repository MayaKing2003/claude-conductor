---
description: Generate suggested subtasks for the open goal
allowed-tools: Read, Bash(node:*), Bash(curl:*)
---
Generate `suggestions.json` for the open goal.

1. `node -e 'fetch("http://localhost:4000/conductor/open").then(async r=>{const j=await r.json();console.log(r.ok?("OK "+j.suggestionsPath+" | "+j.goalDocPath):("ERR "+JSON.stringify(j)))}).catch(e=>console.log("UNREACHABLE "+e.message))'` — ERR/UNREACHABLE → relay, stop.
2. Read the goal doc's Step-by-step plan. Choose **only the parts complex enough to warrant their own deeper planning session** — NOT every step, and NOT "major sections of the work." Straightforward steps stay in the plan. **If `pwd` contains a `launchdarkly` path segment, make the first suggestion "Add feature flag".**
3. Write `suggestionsPath` as STRICT JSON `[{"title","description"}]` (array order = the 1-based numbering). Confirm the count in one line.
