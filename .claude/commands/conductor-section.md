---
description: Generate a goal-doc section — current | desired | plan
argument-hint: "current | desired | plan"
allowed-tools: Read, Grep, Glob, Edit, Write, Bash(node:*), Bash(curl:*)
---
Generate ONE section of the open goal's plan doc. Section: $ARGUMENTS.

1. `node -e 'fetch("http://localhost:4000/conductor/open").then(async r=>{const j=await r.json();console.log(r.ok?("OK "+j.goalDocPath):("ERR "+JSON.stringify(j)))}).catch(e=>console.log("UNREACHABLE "+e.message))'` — ERR (no goal open → `/conductor-goal`) / UNREACHABLE (`/run-conductor`) → relay, stop.
2. Read the goal doc at that path (note the premise + any existing sections).
3. Generate the requested section, **scoping exploration to only what this section needs** (don't map the whole repo):
   - `current` → `## Current state`: how today's code for this goal works — dataflow of the relevant files + how the key objects/types interact.
   - `desired` → `## Desired state`: the desired functionality + what it looks like in code.
   - `plan` → `## Step-by-step plan`: current → desired (uses the other two; note if they're missing).
4. Edit the doc to insert or replace just that `## …` section, leaving the rest. One-line confirm.
