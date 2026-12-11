# Style guide

Documentation mode: humans

These are defaults, not hard rules. Follow them unless you have a reason not to, and
when you depart from one, say why in the commit message or a one-line comment. Rules
that must hold every time belong in the repo's tools (formatter, linter, hooks, CI); the
Enforced section names them. Formatting is the formatter's job, not this guide's.

To change this guide: edit this file, or `tandem style add "<guideline>" --section <name>`.
`tandem style docs humans|agents` switches the documentation mode.

## Documentation

### Both modes
- A comment must never claim something the code doesn't do. A wrong comment is worse than none.
- Update or delete a comment in the same change as the code it describes.
- Never restate what the code says. Comments carry only what the code can't show.
- No commented-out code, changelogs, or author notes in comments; git keeps those.
- Write plainly: no jargon, and name code objects only when the reader needs them.

### For humans
Use when the people reading the code already know it (solo work, one long session).
- Make the code clear first (names, smaller functions); comment only what's still unclear.
- Give a file a header only when its name and folder don't make its purpose clear: one or two lines.
- Give a function a header only when it is complex or central: what it does and why, not how.
- Inline comments explain why, in one line at most.
- Write down units, limits, and surprising constraints; skip the rest.

### For agents
Use when agents without your context will work here (many contributors, new sessions).
- Start each file with its purpose, its main entry points, and what depends on it.
- Give central functions a contract: what they assume, return, change, and throw.
- State invariants and ordering rules where they can be broken, not only where they're set.
- Record why a non-obvious choice was made and what was rejected, so no one "fixes" it.
- Separate intent from behavior: mark known gaps as `Known gap:` and guesses as `Unverified:`.
- Point to the test that checks the code (`Verify: test/x.test.ts`).
- Prefer short labeled lines over prose; every comment must earn its tokens.

## Naming
- Use the project's own words, and one word per concept everywhere: folder, file, function, command, table.
- Never use one word for two different things; list the project's terms in the Glossary below.
- Pick one case style for each kind of name (for example camelCase functions, PascalCase types) and keep it.
- Functions are verbs, values are nouns, booleans read as yes/no questions (`isReady`, `hasLease`).
- Treat acronyms as words (`loadHttpUrl`) and avoid abbreviations the glossary doesn't define.
- Make important names distinct enough to find with a search.
- A name that is hard to choose usually means the thing does too much; split it.

### Glossary
- (term): (what it means here, and the names it appears under)

## Files and folders
- Organize by what the code does; split by layer (core, interface, tests) only at the top.
- Keep the tree shallow: two or three levels for most code.
- Aim for files of roughly 100 to 600 lines, each with one clear job; split by job, not by size alone.
- Keep code that changes together close together.
- Mirror the source layout in the tests.
- Dependencies point one way (interfaces depend on the core, never the reverse).
- Prefer a small interface over a lot of behavior; a layer that only passes calls through is a smell.
- Write code that is easy to delete; don't build for needs that don't exist yet.

## Signposting
- Keep a short map at the root (CLAUDE.md, AGENTS.md, or README): one line per folder and key file.
- Put the exact build, test, and check commands first; they are the most used lines.
- Map only what isn't obvious from the file names: traps, historical names, required order.
- Update the map in the same change that moves things; a stale map is worse than none.
- Link to longer docs instead of copying them.

## Errors
- Use one error shape across the project, with a message that says what to do next.
- Fail loudly at boundaries; never swallow an error without recording it.
- Where possible, design the error away instead of handling it.

## Tests
- Test behavior a user or caller can see, not implementation details.
- Every bug fix comes with a test that fails without the fix.
- Prefer readable tests over clever shared setup.
- Don't test cases that can't happen.

## Commits
- One logical change per commit.
- Subject in the imperative, about 50 characters; the body says why.

## Dependencies
- Prefer the standard library and existing dependencies; justify every new one.
- Pin versions with the lockfile.

## Enforced
- (tool and what it enforces, for example: `npm run check` runs the formatter, linter, types, and tests)

## Misc
