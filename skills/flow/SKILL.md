---
name: flow
description: Runs the whole cycle on one request in automatic mode, plan → write → test → deploy (or another flow from the config), each step starting when the last reports done, with no stops between them unless a step is blocked. Use when the person wants a request taken from idea to pull request without steering each step.
argument-hint: "[what to build or fix] [flow=<name>]"
disable-model-invocation: true
---

**Runs when:** the person types `/tandem:flow <request>`, or picks `flow` with `s` in Tandem's
sidebar. Never on its own. (From a shell, `tandem flow <task> -i "<request>"` does the same
for a task; `f` in the sidebar too.)

Request: $ARGUMENTS

## 1. Find the request
Take the first of these that exists:
1. The request above, minus any `flow=<name>`.
2. What the person asked for in this session's most recent messages.
3. The Tandem task's instructions (`get_task_context`), if they describe work not yet done.

If none exists, reply with exactly: "What should I build? Run `/tandem:flow <what you want
built or fixed>`." and stop.

## 2. Start the flow
Call Tandem's `start_flow` tool with `input` set to the request in one or two sentences
(and `name` if the request said `flow=<name>`). If the tool isn't available, this session
isn't one Tandem started: say so, and suggest `tandem plan "<request>"` instead.

## 3. Follow it
`start_flow` returns the first step's instructions (the plan skill). Follow them now, as if
they had been typed. That step ends by calling `finish_step`; then end your turn. Tandem
checks the step and continues this session with the next skill, passing the earlier
steps' outputs along, until the flow is done or a step is blocked.

Don't run the later steps yourself, and don't ask the person anything between steps: each
step runs in automatic mode and decides at forks. The person can pause the flow at any
point by typing to you; `tandem flow resume` continues it.
