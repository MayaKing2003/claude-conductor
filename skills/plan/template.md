# [Feature] Plan

Chosen proposal: [name] ([one-line reason])

## Current Context
- What exists today and how the pieces connect (`path:line`)
- The gap or pain point this change addresses
- Repo check command and its result before the change

## Requirements
1. [Must-have behavior] -> proved by [test name or exact check]
2. ...

Non-functional (only if they matter here): performance, security, compatibility.

## Design Decisions
### [Decision]
Chose [approach] because [reason tied to the code]. Considered [alternative]: [why not].

## Technical Design
Key types, function signatures, and data shapes in the repo's language. Integration
points: what calls what, and any contract (API, file format, CLI output) that changes.

## Files Changed
These should be the only files the change touches.
- `path/to/file` (relevant lines 23-49): what changes
- `path/to/new_file` (new): what it holds

## Tasks
1. [Task]: files, change, verify with `[command]` -> expect [result]
2. ...

## Testing Strategy
Tests that would fail if the requirement broke. List each case. Mock only what can't run
for real (network, time, paid services).

## Assumptions and Open Questions
- Assumed: ...
- Open: ...
