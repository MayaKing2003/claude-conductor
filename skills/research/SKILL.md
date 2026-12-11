---
name: research
description: Documents how the codebase works today, with file and line references, without suggesting changes. With "style", it also brings the repo's style guide (.tandem/style.md) in line with the conventions the code actually follows. With "bugs", it turns patterns in Tandem's bug log into proposed skill changes. Use to understand code before changing it, or via `tandem style learn`.
argument-hint: "[question or area] [style | bugs] [mode=auto]"
disable-model-invocation: true
---

**Runs when:** the person types `/tandem:research [question]`, picks `research` with `s` in
Tandem's sidebar, or runs `tandem step <task> research`, `tandem style learn <task>` (adds
`style`) or follows `tandem bugs patterns`' pointer (`bugs`). Never on its own.

Describe the code exactly as it is. No suggestions, no judgments, no redesign.

Input: $ARGUMENTS
A question or area to research. `style` means: also update the style guide (part 2).
`bugs` means: skip parts 1 and 2 and do part 3.
Without a question, research what a newcomer needs: layout, entry points, data flow,
how to build and test. `mode=auto`: don't ask; follow the rules below for what may be
changed without asking.

## Part 1: Research
1. Read every file the input names, fully.
2. Split the question into areas and research independent areas in parallel (subagents
   for broad searches; keep their conclusions). Use `git log` where history explains
   why the code is the way it is.
3. Prefer live code over docs when they disagree, and note the disagreement.
4. Write `.tam/runs/<task id>/research.md` (or `research/<date>-<slug>.md` if the repo
   keeps a `research/` folder): a summary of three to six sentences, then findings by
   area with references like `path/to/file.ts:120-145`, then how the areas connect.

## Part 2: Update the style guide (only with `style`)
1. If `.tandem/style.md` doesn't exist, run `tandem style init`.
2. Gather conventions from the strongest evidence first:
   1. Config and CI: formatter, linter, type checker settings, scripts the repo runs.
      These are enforced; list them under `## Enforced` and don't restate their rules.
   2. Recent commits (`git log -p --since=6.months`) and the most-changed files: newer
      patterns win over old ones.
   3. Patterns most files share, counted, not eyeballed (for example: of 40 files, 37
      name functions in camelCase). Name the count in your notes.
   4. Test layout and naming.
   5. Existing docs and review comments.
   Ignore single examples, vendored or generated code, and anything the formatter decides.
3. Fill the Glossary with the project's own terms (one term per concept, and the names
   it appears under: folder, file, function, command, table).
4. For each convention the guide lacks, add it with
   `tandem style add "<guideline> (<evidence>)" --section <name>`. It refuses duplicates,
   contradictions, and a guide that's too long: when it refuses, don't force it; report
   the refusal instead.
5. Where the code consistently does the opposite of an existing guideline, don't change
   that line: report it ("guide says X; 31 of 34 files do Y") for the person to decide.
6. Never delete or reword the person's lines. Typed by a person (no `mode=auto`): show
   the guidelines you plan to add and ask before running `tandem style add`.
7. Run `tandem style check` and include its result.

## Part 3: Improve the skills from the bug log (only with `bugs`)
1. Run `tandem bugs patterns` and `tandem bugs --json -n 200`.
2. Pick the patterns worth acting on: a lesson repeated at least twice, or a kind of bug
   that's at least a quarter of the log. One-off bugs aren't patterns.
3. For each, find the step that should have caught it (`missedBy`) and read that skill
   (`tandem skills show <name>`). Write the smallest change that would have caught it:
   usually one line added to a checklist or the error sweep, worded as a rule. Don't add
   a rule the skill already states; if it does and bugs still slip through, say so
   instead (the rule may need to be more specific or moved earlier).
4. Show each proposal: the pattern and its count, the skill, the exact line to add or
   change. Apply only what the person approves, with `tandem skills edit <name>` (it makes
   their own copy, so upgrades never overwrite it). `mode=auto`: propose only.

## Finish
Print the summary, the research file's path, and (with `style`) what was added, what was
refused, and the disagreements. If Tandem's `finish_step` tool is available, call it with
`output` set to the research file, a `summary`, and `outcome` `done`.
