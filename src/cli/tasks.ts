// `tandem new / list / show / recap / done`, `tandem goal ...`, and `tandem task ...`.
import { basename } from "node:path";
import { type Command, InvalidArgumentError, Option } from "commander";
import {
  activeLeases,
  addDependency,
  autoLand,
  buildRecap,
  type ChainStart,
  createGoal,
  createTask,
  type Db,
  deleteTask,
  dependenciesOf,
  type Goal,
  getActiveSession,
  getLatestCheckpoint,
  getTask,
  importIssues,
  type LandingPreview,
  landTask,
  listGoals,
  listHandoffs,
  listHandoffsFrom,
  listTasks,
  mainRepoRoot,
  openPr,
  planPr,
  postRecap,
  previewLanding,
  releaseLeases,
  removeDependencies,
  removeWorktree,
  resolveDbPath,
  type Session,
  setTaskAgent,
  setTaskLifecycle,
  shortTime,
  startReadyTasksFrom,
  statusBadge,
  stopTask,
  TamError,
  type Task,
  type TaskLifecycle,
  unmetDependencies,
  writeWaits,
} from "../core";
import { action, EVERYDAY, MORE, parseId, parsePositive, TASKS } from "./output";
import { blue, bold, colorFor, dim } from "./style";

/** "3,5" or "#3 #5" → [3, 5]. */
const idList = (v: string, prev: number[] = []) => [
  ...prev,
  ...v
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((x) => idArg(x)),
];

/** Start any task whose chain this command just completed. */
const startedNow = (db: Db) => startReadyTasksFrom(db, process.cwd(), resolveDbPath());

export function startedText(started: ChainStart[]): string {
  return started
    .map((s) =>
      s.error
        ? `Couldn't start waiting task #${s.taskId}: ${s.error} (tandem open ${s.taskId})`
        : `Started waiting task #${s.taskId} (tandem open ${s.taskId} to watch)`,
    )
    .join("\n");
}

const idArg = (v: string) => {
  try {
    return parseId(v);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
};

/**
 * `--goal` if given; otherwise the only goal, if there is exactly one. A repo with no goals
 * gets one named after its folder, so the first `tandem plan` or `tandem new` just works.
 */
export function resolveGoalId(db: Db, goal: number | undefined): number {
  if (goal !== undefined) return goal;
  const goals = listGoals(db);
  if (goals.length === 1) return (goals[0] as Goal).id;
  if (goals.length === 0) {
    return createGoal(db, { title: basename(mainRepoRoot(process.cwd())) }).id;
  }
  throw new TamError(
    "INVALID_INPUT",
    `${goals.length} goals exist; say which one`,
    "pass --goal <id> (`tandem goal list` shows them)",
  );
}

export interface TaskView extends Task {
  session: Pick<Session, "id" | "status" | "tmuxPane"> | null;
  /** A subtask whose agent finished and handed back a completed result: `tandem land` it. */
  readyToLand: boolean;
  /** Tasks it waits for in a chain (it starts when they hand back). */
  waitsFor: number[];
  /** Why it was told to wait its turn to write, if it was. */
  writeWait: string | null;
}

function withSession(db: Db, task: Task): TaskView {
  const s = getActiveSession(db, task.id);
  const readyToLand =
    !s &&
    task.lifecycle === "open" &&
    task.parentTaskId !== null &&
    task.branch !== null &&
    listHandoffsFrom(db, task.id).at(-1)?.outcome === "completed";
  return {
    ...task,
    session: s ? { id: s.id, status: s.status, tmuxPane: s.tmuxPane } : null,
    readyToLand,
    waitsFor: unmetDependencies(db).get(task.id) ?? [],
    writeWait: writeWaits(db).get(task.id) ?? null,
  };
}

const taskLine = (t: TaskView, lead = "") => {
  // the same badge the sidebar shows (App.tsx rowBadge)
  const s = t.session?.status ?? null;
  const b =
    !s && t.lifecycle === "open" && t.waitsFor.length
      ? { text: `⧗ after ${t.waitsFor.map((id) => `#${id}`).join(" ")}`, color: "gray" as const }
      : !s && t.readyToLand
        ? { text: "⇡ ready to land", color: "green" as const }
        : s === "idle" && t.writeWait && !t.writeWait.startsWith("ready:")
          ? { text: "⧗ waiting", color: "yellow" as const }
          : statusBadge(s, t.lifecycle);
  const title = t.lifecycle === "open" ? t.title : dim(t.title);
  return `${dim(lead)}${dim(`#${t.id}`)}  ${title}  ${colorFor[b.color](b.text)}`;
};

type Progress = Record<number, { done: number; total: number }>;

/** Tasks grouped by goal, subtasks under their parent with tree guides. */
function formatTree(goals: Goal[], tasks: TaskView[], progress: Progress): string {
  if (goals.length === 0) return 'No goals yet. Create one with `tandem goal new "<title>"`.';
  const lines: string[] = [];
  const childrenOf = (id: number | null) => tasks.filter((t) => t.parentTaskId === id);
  const walk = (t: TaskView, lead: string, guide: string) => {
    lines.push(taskLine(t, `${lead}${guide}`));
    const kids = childrenOf(t.id);
    const next = guide === "" ? lead : `${lead}${guide === "└─ " ? "   " : "│  "}`;
    for (const [i, c] of kids.entries()) walk(c, next, i === kids.length - 1 ? "└─ " : "├─ ");
  };
  for (const [gi, g] of goals.entries()) {
    if (gi > 0) lines.push("");
    const p = progress[g.id];
    lines.push(
      `${bold(blue(g.title))}  ${dim(`goal ${g.id}${p ? ` · ${p.done}/${p.total} done` : ""}`)}`,
    );
    const roots = tasks.filter(
      (t) =>
        t.goalId === g.id &&
        (t.parentTaskId === null || !tasks.some((p) => p.id === t.parentTaskId)),
    );
    if (roots.length === 0) lines.push(dim("  (no tasks)"));
    for (const t of roots) walk(t, "  ", "");
  }
  return lines.join("\n");
}

function listAction(opts: { goal?: number; all?: boolean }) {
  return action(
    ({ db }) => {
      const goals = listGoals(db).filter((g) => opts.goal === undefined || g.id === opts.goal);
      const lifecycles: TaskLifecycle[] = opts.all ? ["open", "closed", "archived"] : ["open"];
      const tasks = listTasks(db, { goalId: opts.goal, lifecycles }).map((t) => withSession(db, t));
      const progress: Progress = {};
      for (const t of listTasks(db, { goalId: opts.goal, lifecycles: ["open", "closed"] })) {
        const p = progress[t.goalId] ?? { done: 0, total: 0 };
        progress[t.goalId] = p;
        p.total++;
        if (t.lifecycle === "closed") p.done++;
      }
      return { goals, tasks, progress };
    },
    ({ goals, tasks, progress }) => formatTree(goals, tasks, progress),
  );
}

export function registerTaskCommands(program: Command): void {
  const goal = program
    .command("goal")
    .helpGroup(TASKS)
    .description("Goals group tasks: tandem goal new <title>, tandem goal list");
  goal
    .command("new <title>")
    .alias("add")
    .description("Create a goal")
    .action(
      action(
        ({ db }, title: string) => createGoal(db, { title }),
        (g) => `Created goal ${g.id}: ${g.title}`,
      ),
    );
  goal
    .command("list")
    .description("List goals")
    .action(
      action(
        ({ db }) => listGoals(db),
        (gs) => (gs.length ? gs.map((g) => `${g.id}  ${g.title}`).join("\n") : "No goals yet."),
      ),
    );

  const task = program
    .command("task")
    .helpGroup(TASKS)
    .description(
      "More task commands: archive, reopen, delete (and the long forms add, show, close)",
    );
  const newTask = (cmd: Command) =>
    cmd
      .option("-g, --goal <id>", "goal id (optional when there's only one goal)", idArg)
      .option("-i, --instructions <text>", "what the agent should do", "")
      .option("-p, --parent <id>", "make it a subtask of this task", idArg)
      .option("--agent <name>", "coding agent to run it: claude (default), codex, gemini")
      .option(
        "-a, --after <ids>",
        "start its agent by itself once these tasks finish (comma-separated)",
        idList,
      )
      .action(function (
        this: Command,
        title: string,
        opts: {
          goal?: number;
          instructions: string;
          parent?: number;
          after?: number[];
          agent?: string;
        },
      ) {
        return action(
          ({ db }) => {
            const goalId =
              opts.parent !== undefined && opts.goal === undefined
                ? getTask(db, opts.parent).goalId
                : resolveGoalId(db, opts.goal);
            const t = db
              .transaction(() => {
                const created = createTask(db, {
                  goalId,
                  title,
                  instructions: opts.instructions,
                  parentTaskId: opts.parent,
                });
                for (const id of opts.after ?? []) addDependency(db, created.id, id);
                return opts.agent ? setTaskAgent(db, created.id, opts.agent) : created;
              })
              .immediate();
            const started = opts.after?.length ? startedNow(db) : [];
            return { ...t, after: opts.after ?? [], started };
          },
          (t) =>
            [
              t.after.length && !t.started.some((s) => s.taskId === t.id)
                ? `Created task #${t.id}: ${t.title}  (starts by itself after ${t.after.map((id) => `#${id}`).join(", ")})`
                : `Created task #${t.id}: ${t.title}${t.after.length ? "" : `  (start it: tandem open ${t.id})`}`,
              startedText(t.started),
            ]
              .filter(Boolean)
              .join("\n"),
        ).call(this);
      });
  newTask(program.command("new <title>").helpGroup(EVERYDAY).description("Create a task"));
  newTask(
    task.command("add <title>").alias("new").description("Create a task (same as tandem new)"),
  );
  task
    .command("list")
    .description("List tasks grouped by goal")
    .option("-g, --goal <id>", "only this goal", idArg)
    .option("-a, --all", "include closed and archived tasks")
    .action(function (this: Command, opts: { goal?: number; all?: boolean }) {
      return listAction(opts).call(this);
    });
  const showTask = (cmd: Command) =>
    cmd.action(
      action(
        ({ db }, id: string) => {
          const t = withSession(db, getTask(db, parseId(id)));
          const checkpoint = getLatestCheckpoint(db, t.id) ?? null;
          const results = listHandoffs(db, t.id, { unreadOnly: true });
          const wait = writeWaits(db).get(t.id);
          return {
            ...t,
            checkpoint,
            waitingResults: results,
            files: activeLeases(db, { taskId: t.id }).map((l) => ({
              path: l.path,
              granted: l.grantedAt !== null,
            })),
            writeWait: wait?.startsWith("ready:") ? null : (wait ?? null),
          };
        },
        (t) => {
          const cp = t.checkpoint;
          const list = (label: string, items: string[]) =>
            items.length ? `    ${dim(label)} ${items.join("; ")}` : "";
          return [
            taskLine(t),
            `  ${dim("goal")} ${t.goalId}${t.parentTaskId ? `  ${dim("parent")} #${t.parentTaskId}` : ""}`,
            t.instructions ? `  ${dim("instructions")} ${t.instructions}` : "",
            t.branch
              ? `  ${dim("branch")} ${t.branch}  ${dim("worktree")} ${t.worktreePath ?? "removed"}`
              : "",
            t.agent !== "claude" ? `  ${dim("agent")} ${t.agent}` : "",
            t.files.length
              ? `  ${dim("files")} ${t.files.map((f) => (f.granted ? f.path : `${f.path} ${dim("(in line)")}`)).join(", ")}`
              : "",
            t.writeWait ? `  ${colorFor.yellow(`⧗ ${t.writeWait}`)}` : "",
            cp
              ? `  ${dim(cp.kind === "manual" ? "checkpoint" : "auto snapshot")} ${dim(shortTime(cp.createdAt))}`
              : `  ${dim("no checkpoint yet")}`,
            cp ? list("asked", cp.requests) : "",
            cp?.current ? `    ${dim("now")} ${cp.current}` : "",
            cp ? list("done", cp.completed) : "",
            cp ? list("decided", cp.decisions) : "",
            cp ? list("tried", cp.tried) : "",
            cp ? list("touched", cp.files) : "",
            cp
              ? list(
                  "checked",
                  cp.verification.map((v) => `${v.command} ${v.result}`),
                )
              : "",
            cp ? list("blocked", cp.blockers) : "",
            cp ? list("next", cp.nextSteps) : "",
            ...t.waitingResults.map(
              (h) => `  ${dim("↩ result from")} #${h.childTaskId} (${h.outcome}): ${h.summary}`,
            ),
          ]
            .filter(Boolean)
            .join("\n");
        },
      ),
    );
  showTask(program.command("show <task>").helpGroup(EVERYDAY).description("Show one task"));
  showTask(task.command("show <id>").description("Show one task (same as tandem show)"));

  program
    .command("recap <task>")
    .helpGroup(EVERYDAY)
    .description(
      "Summarize a task's whole record (done, decisions, subtasks, next steps) as Markdown for a PR or standup",
    )
    .option("--post", "also post it as a comment on the GitHub issue the task came from")
    .action(
      action(
        ({ db }, id: string, opts: { post?: boolean }) => {
          const taskId = parseId(id);
          const markdown = buildRecap(db, taskId);
          return opts.post
            ? { markdown, posted: postRecap(db, taskId, process.cwd()) }
            : { markdown };
        },
        (r) =>
          "posted" in r && r.posted
            ? `Posted the recap on ${r.posted.url}${r.posted.comment ? `\n${r.posted.comment}` : ""}`
            : r.markdown,
      ),
    );

  program
    .command("import <source>")
    .helpGroup(TASKS)
    .description("Turn open GitHub issues into tasks: tandem import gh (each issue once)")
    .option("-g, --goal <id>", "goal for the new tasks (default: the only goal)", idArg)
    .option("-l, --label <label>", "only issues with this label")
    .option("-s, --search <query>", "only issues matching this GitHub search")
    .option("-n, --limit <n>", "most issues to import", "30")
    .action(function (
      this: Command,
      source: string,
      opts: { goal?: number; label?: string; search?: string; limit: string },
    ) {
      return action(
        ({ db }) => {
          if (source !== "gh" && source !== "github") {
            throw new TamError("INVALID_INPUT", `unknown source: ${source}`, "tandem import gh");
          }
          const goalId =
            opts.goal ??
            (listGoals(db).length === 0
              ? createGoal(db, { title: "GitHub issues" }).id
              : resolveGoalId(db, undefined));
          return importIssues(db, {
            cwd: process.cwd(),
            goalId,
            label: opts.label,
            search: opts.search,
            limit: parsePositive(opts.limit, "--limit"),
          });
        },
        (r) =>
          [
            ...r.created.map((t) => `Created task #${t.id}: ${t.title}`),
            r.skipped.length ? dim(`${r.skipped.length} already imported`) : "",
            r.created.length === 0 && r.skipped.length === 0 ? "No open issues matched" : "",
          ]
            .filter(Boolean)
            .join("\n"),
      ).call(this);
    });

  program
    .command("pr <task>")
    .helpGroup(MORE)
    .description("Push a subtask's branch and open a pull request with its recap as the body")
    .option(
      "-b, --base <branch>",
      "branch to merge into (default: the parent's branch, else the repo default)",
    )
    .option("--dry-run", "show the title and body without pushing")
    .action(function (this: Command, id: string, opts: { base?: string; dryRun?: boolean }) {
      return action(
        ({ db }) => {
          const taskId = parseId(id);
          return opts.dryRun ? planPr(db, taskId, opts) : openPr(db, taskId, opts);
        },
        (r) =>
          "url" in r
            ? `Opened ${r.url}`
            : [
                `${bold(r.title)}  ${dim(`${r.branch} → ${r.base ?? "default branch"}`)}`,
                "",
                r.body,
              ].join("\n"),
      ).call(this);
    });

  const lifecycle = (name: string, to: TaskLifecycle, verb: string) =>
    task
      .command(`${name} <id>`)
      .description(`${verb[0]?.toUpperCase()}${verb.slice(1)} a task`)
      .option("-f, --force", "stop its running agent instead of refusing")
      .action(function (this: Command, id: string, opts: { force?: boolean }) {
        return action(
          ({ db }) => {
            if (opts.force) stopTask(db, parseId(id)); // close its pane too, not just the record
            return setTaskLifecycle(db, parseId(id), to, { force: opts.force });
          },
          (t) => `Task #${t.id} ${verb}d`,
        ).call(this);
      });
  lifecycle("close", "closed", "close");
  program
    .command("done <task>")
    .helpGroup(EVERYDAY)
    .description("Mark a task done (closes it; its history is kept)")
    .option("-f, --force", "stop its running agent instead of refusing")
    .action(function (this: Command, id: string, opts: { force?: boolean }) {
      return action(
        ({ db }) => {
          if (opts.force) stopTask(db, parseId(id));
          const t = setTaskLifecycle(db, parseId(id), "closed", { force: opts.force });
          return { ...t, started: startedNow(db) };
        },
        (t) => [`Task #${t.id} done`, startedText(t.started)].filter(Boolean).join("\n"),
      ).call(this);
    });
  program
    .command("stop <task>")
    .helpGroup(TASKS)
    .description("Stop a task's running agent; the task stays open and ⏎ / tandem open restarts it")
    .action(function (this: Command, id: string) {
      return action(
        ({ db }) => ({ id: parseId(id), session: stopTask(db, parseId(id)) ?? null }),
        (r) => (r.session ? `Stopped #${r.id}'s agent` : `#${r.id} has no running agent`),
      ).call(this);
    });
  program
    .command("clean <task>")
    .helpGroup(TASKS)
    .description(
      "Remove a finished subtask's worktree (its branch and commits are kept); refuses if it has unsaved changes",
    )
    .action(function (this: Command, id: string) {
      return action(
        ({ db }) => removeWorktree(db, parseId(id), mainRepoRoot(process.cwd())),
        (r) => `Removed ${r.path}${r.branch ? ` (branch ${r.branch} kept)` : ""}`,
      ).call(this);
    });
  program
    .command("chain <task>")
    .helpGroup(TASKS)
    .description(
      "Make a task wait for others and start by itself when they finish: tandem chain 7 --after 5",
    )
    .option("-a, --after <ids>", "tasks to wait for (comma-separated)", idList)
    .option("--clear", "stop waiting")
    .action(function (this: Command, id: string, opts: { after?: number[]; clear?: boolean }) {
      return action(
        ({ db }) => {
          const taskId = parseId(id);
          if (opts.clear) removeDependencies(db, taskId);
          for (const a of opts.after ?? []) addDependency(db, taskId, a);
          const started = opts.after?.length ? startedNow(db) : [];
          return { taskId, after: dependenciesOf(db, taskId), started };
        },
        (r) =>
          [
            r.after.length
              ? `#${r.taskId} starts after ${r.after.map((d) => `#${d.task.id}${d.done ? " (done)" : ""}`).join(", ")}`
              : `#${r.taskId} doesn't wait for anything`,
            startedText(r.started),
          ]
            .filter(Boolean)
            .join("\n"),
      ).call(this);
    });
  program
    .command("land <task>")
    .helpGroup(EVERYDAY)
    .description(
      "Preview merging a subtask's branch into its parent (commits, files, conflicts); --merge to merge it and mark it done",
    )
    .option("-m, --merge", "merge it (no fast-forward) and close the subtask")
    .addOption(
      new Option(
        "--auto",
        "land as soon as its agent ends its turn, if clean (run by Tandem)",
      ).hideHelp(),
    )
    .action(function (this: Command, id: string, opts: { merge?: boolean; auto?: boolean }) {
      return action(
        ({ db }) => {
          const taskId = parseId(id);
          const where = { cwd: process.cwd(), dbPath: resolveDbPath() };
          if (opts.auto) {
            const r = autoLand(db, taskId, where);
            if (!r.result)
              return {
                notLanded: r.sentBack ? [...r.blockers, "sent back to resolve"] : r.blockers,
              };
            return r.result;
          }
          if (!opts.merge) return { preview: previewLanding(db, taskId, process.cwd()) };
          return landTask(db, taskId, where);
        },
        (r) =>
          "commit" in r
            ? [
                `Landed #${r.preview.child.id} into ${r.preview.into.branch} (${r.commit.slice(0, 7)}); #${r.preview.child.id} is done`,
                startedText(r.started),
                ...r.warnings.map((w) => colorFor.yellow(w)),
                r.woke.length
                  ? `Told ${r.woke.map((w) => `#${w.taskId}`).join(", ")} they can write again`
                  : "",
              ]
                .filter(Boolean)
                .join("\n")
            : "notLanded" in r && r.notLanded
              ? `Not landed: ${r.notLanded.join("; ")}`
              : formatLanding(r.preview as LandingPreview),
      ).call(this);
    });

  program
    .command("unlock <task>")
    .helpGroup(MORE)
    .description("Release a subtask's claims on files (if it's stuck), so others waiting can write")
    .action(
      action(
        ({ db }, id: string) => releaseLeases(db, parseId(id)),
        (r) =>
          r.freed.length
            ? `Released ${r.freed.join(", ")}${r.woke.length ? `; told ${r.woke.map((w) => `#${w.taskId}`).join(", ")} to go on` : ""}`
            : "It held no files.",
      ),
    );
  lifecycle("archive", "archived", "archive");
  lifecycle("reopen", "open", "reopen");

  task
    .command("delete <id>")
    .description("Delete a task and its history (its git branch/worktree are kept)")
    .option("-f, --force", "delete even if its agent is running")
    .action(function (this: Command, id: string, opts: { force?: boolean }) {
      return action(
        ({ db }) => {
          const taskId = parseId(id);
          deleteTask(db, taskId, { force: opts.force });
          return { deleted: taskId };
        },
        (r) => `Deleted task #${r.deleted}`,
      ).call(this);
    });

  program
    .command("list")
    .helpGroup(EVERYDAY)
    .description("List open tasks and what their agents are doing (--all: closed ones too)")
    .option("-g, --goal <id>", "only this goal", idArg)
    .option("-a, --all", "include closed and archived tasks")
    .action(function (this: Command, opts: { goal?: number; all?: boolean }) {
      return listAction(opts).call(this);
    });
}

export function formatLanding(p: LandingPreview): string {
  const lines = [
    `${bold(`#${p.child.id} ${p.child.title}`)}  ${dim(`${p.child.branch} → ${p.into.branch ?? "HEAD"} (#${p.parent.id}'s checkout)`)}`,
  ];
  if (p.handoff) lines.push(`  ${dim("result")} ${p.handoff.outcome}: ${p.handoff.summary}`);
  if (p.verdict) {
    lines.push(
      `  ${dim("checks")} ${p.verdict === "verified" ? colorFor.green("✓ verified") : colorFor.red("✗ contradicted (tandem verify)")}`,
    );
  }
  if (p.commits.length) {
    lines.push(`  ${dim(`${p.commits.length} commit${p.commits.length === 1 ? "" : "s"}`)}`);
    for (const c of p.commits.slice(0, 10)) lines.push(`    ${c}`);
    if (p.commits.length > 10) lines.push(dim(`    … ${p.commits.length - 10} more`));
  }
  if (p.diffstat) lines.push(`  ${dim(p.diffstat)}`);
  for (const f of p.conflicts) lines.push(`  ${colorFor.red(`conflict: ${f}`)}`);
  lines.push(
    p.blockers.length
      ? colorFor.yellow(`Not ready: ${p.blockers.join("; ")}`)
      : colorFor.green(`Ready to land: tandem land ${p.child.id} --merge`),
  );
  return lines.join("\n");
}
