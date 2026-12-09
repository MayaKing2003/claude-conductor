// `tam new / list / show / recap / done`, `tam goal ...`, and `tam task ...`.
import { type Command, InvalidArgumentError } from "commander";
import {
  buildRecap,
  createGoal,
  createTask,
  type Db,
  deleteTask,
  type Goal,
  getActiveSession,
  getTask,
  listGoals,
  listTasks,
  type Session,
  setTaskLifecycle,
  statusBadge,
  TamError,
  type Task,
  type TaskLifecycle,
} from "../core";
import { action, EVERYDAY, parseId, TASKS } from "./output";
import { blue, bold, colorFor, dim } from "./style";

const idArg = (v: string) => {
  try {
    return parseId(v);
  } catch (err) {
    throw new InvalidArgumentError((err as Error).message);
  }
};

/** `--goal` if given; otherwise the only goal, if there is exactly one. */
function resolveGoalId(db: Db, goal: number | undefined): number {
  if (goal !== undefined) return goal;
  const goals = listGoals(db);
  if (goals.length === 1) return (goals[0] as Goal).id;
  throw new TamError(
    "INVALID_INPUT",
    goals.length === 0 ? "no goals yet" : `${goals.length} goals exist; say which one`,
    goals.length === 0 ? 'create one with `tam goal new "<title>"`' : "pass --goal <id>",
  );
}

export interface TaskView extends Task {
  session: Pick<Session, "id" | "status" | "tmuxPane"> | null;
}

function withSession(db: Db, task: Task): TaskView {
  const s = getActiveSession(db, task.id);
  return { ...task, session: s ? { id: s.id, status: s.status, tmuxPane: s.tmuxPane } : null };
}

const taskLine = (t: TaskView, lead = "") => {
  const b = statusBadge(t.session?.status ?? null, t.lifecycle);
  const title = t.lifecycle === "open" ? t.title : dim(t.title);
  return `${dim(lead)}${dim(`#${t.id}`)}  ${title}  ${colorFor[b.color](b.text)}`;
};

type Progress = Record<number, { done: number; total: number }>;

/** Tasks grouped by goal, subtasks under their parent with tree guides. */
function formatTree(goals: Goal[], tasks: TaskView[], progress: Progress): string {
  if (goals.length === 0) return 'No goals yet. Create one with `tam goal new "<title>"`.';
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
    .description("Goals group tasks: tam goal new <title>, tam goal list");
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
      "More task commands: archive, reopen, delete (and the long forms of new, show, done)",
    );
  const newTask = (cmd: Command) =>
    cmd
      .option("-g, --goal <id>", "goal id (optional when there's only one goal)", idArg)
      .option("-i, --instructions <text>", "what the agent should do", "")
      .option("-p, --parent <id>", "make it a subtask of this task", idArg)
      .action(function (
        this: Command,
        title: string,
        opts: { goal?: number; instructions: string; parent?: number },
      ) {
        return action(
          ({ db }) => {
            const goalId =
              opts.parent !== undefined && opts.goal === undefined
                ? getTask(db, opts.parent).goalId
                : resolveGoalId(db, opts.goal);
            return createTask(db, {
              goalId,
              title,
              instructions: opts.instructions,
              parentTaskId: opts.parent,
            });
          },
          (t) => `Created task #${t.id}: ${t.title}  (start it: tam open ${t.id})`,
        ).call(this);
      });
  newTask(program.command("new <title>").helpGroup(EVERYDAY).description("Create a task"));
  newTask(task.command("add <title>").alias("new").description("Create a task (same as tam new)"));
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
        ({ db }, id: string) => withSession(db, getTask(db, parseId(id))),
        (t) =>
          [
            taskLine(t),
            `  ${dim("goal")} ${t.goalId}${t.parentTaskId ? `  ${dim("parent")} #${t.parentTaskId}` : ""}`,
            t.instructions ? `  ${dim("instructions")} ${t.instructions}` : "",
            t.branch ? `  ${dim("branch")} ${t.branch}  ${dim("worktree")} ${t.worktreePath}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
      ),
    );
  showTask(program.command("show <task>").helpGroup(EVERYDAY).description("Show one task"));
  showTask(task.command("show <id>").description("Show one task (same as tam show)"));

  program
    .command("recap <task>")
    .helpGroup(EVERYDAY)
    .description(
      "Summarize a task's whole record (done, decisions, subtasks, next steps) as Markdown for a PR or standup",
    )
    .action(
      action(
        ({ db }, id: string) => ({ markdown: buildRecap(db, parseId(id)) }),
        (r) => r.markdown,
      ),
    );

  const lifecycle = (name: string, to: TaskLifecycle, verb: string) =>
    task
      .command(`${name} <id>`)
      .description(`${verb[0]?.toUpperCase()}${verb.slice(1)} a task`)
      .option("-f, --force", "stop its running agent instead of refusing")
      .action(function (this: Command, id: string, opts: { force?: boolean }) {
        return action(
          ({ db }) => setTaskLifecycle(db, parseId(id), to, { force: opts.force }),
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
        ({ db }) => setTaskLifecycle(db, parseId(id), "closed", { force: opts.force }),
        (t) => `Task #${t.id} done`,
      ).call(this);
    });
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
