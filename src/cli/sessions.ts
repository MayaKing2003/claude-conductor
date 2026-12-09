// `tam start` and `tam session ...`.
import type { Command } from "commander";
import {
  agentTime,
  endSession,
  findTask,
  formatDuration,
  formatMs,
  getTask,
  getTaskHistory,
  HISTORY_SYMBOL,
  type HistoryEntry,
  historyEntries,
  launchSession,
  listSessions,
  mainRepoRoot,
  openTask,
  resolveDbPath,
  type Session,
  shortTime,
  startTask,
  type TaskHistory,
} from "../core";
import { action, parseId } from "./output";

/** How a person reads a session status ("stopped" is stored, "ended" is shown). */
export const statusWord = (s: Session["status"]) => (s === "stopped" ? "ended" : s);

function formatSessions(ss: (Session & { taskTitle: string | null })[]): string {
  if (ss.length === 0) return "No sessions.";
  const now = new Date().toISOString();
  return ss
    .map((s) => {
      const dur = formatDuration(s.startedAt, s.endedAt ?? now);
      const tail =
        s.status === "stopped"
          ? `ran ${dur}${s.exitReason ? `, ${s.exitReason}` : ""}`
          : `for ${dur}, pane ${s.tmuxPane ?? "-"}`;
      return `${statusWord(s.status).padEnd(8)} #${s.taskId} ${s.taskTitle ?? ""}  ·  started ${shortTime(s.startedAt)}, ${tail}  ·  ${s.id}`;
    })
    .join("\n");
}

const countAll = (h: TaskHistory, f: (n: TaskHistory) => number): number =>
  f(h) + h.children.reduce((n, c) => n + countAll(c, f), 0);

export function formatHistory(h: TaskHistory, entries: HistoryEntry[]): string {
  const t = h.task;
  const sessions = h.sessions.length;
  const subtasks = countAll(h, (n) => n.children.length);
  const header = [
    `#${t.id} ${t.title}`,
    t.lifecycle,
    `${sessions} session${sessions === 1 ? "" : "s"}`,
    sessions ? `${formatMs(agentTime(h.sessions))} agent time` : null,
    subtasks ? `${subtasks} subtask${subtasks === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lines = entries.map(
    (e) =>
      `  ${shortTime(e.at)}  ${"  ".repeat(e.depth)}${HISTORY_SYMBOL[e.kind]} #${e.taskId}  ${e.text}`,
  );
  return [header, ...lines].join("\n");
}

export function registerSessionCommands(program: Command): void {
  program
    .command("start <task>")
    .description("Start an agent session for a task in the tmux workspace")
    .action(
      action(
        ({ db }, taskArg: string) => {
          const taskId = parseId(taskArg);
          const r = launchSession(db, taskId, {
            dbPath: resolveDbPath(),
            root: mainRepoRoot(process.cwd()),
          });
          return { ...r, task: getTask(db, taskId) };
        },
        (r) =>
          [
            `Started session ${r.session.id} for task #${r.task.id} (pane ${r.paneId})`,
            `  view it: tmux attach -t ${r.tmuxSession}`,
          ].join("\n"),
      ),
    );

  program
    .command("switch <task>")
    .description("Bring a task's agent into view in the workspace")
    .option("-s, --start", "if it has no session, resume its last conversation or start one")
    .action(function (this: Command, taskArg: string, opts: { start?: boolean }) {
      return action(
        ({ db }) =>
          openTask(db, parseId(taskArg), {
            root: mainRepoRoot(process.cwd()),
            dbPath: resolveDbPath(),
            start: opts.start ? "resume" : undefined,
          }),
        (r) => `Showing task #${r.session.taskId} (pane ${r.session.tmuxPane})`,
      ).call(this);
    });

  program
    .command("resume <task>")
    .description(
      "Continue a task: resume its last conversation (or start fresh from its saved brief), and show it",
    )
    .option("-n, --new", "start a new conversation seeded with the task brief")
    .action(function (this: Command, taskArg: string, opts: { new?: boolean }) {
      return action(
        ({ db }) => {
          const taskId = parseId(taskArg);
          const ctx = { root: mainRepoRoot(process.cwd()), dbPath: resolveDbPath() };
          if (opts.new) {
            const { session } = startTask(db, taskId, { ...ctx, mode: "new" });
            openTask(db, taskId, ctx);
            return { session, launched: true, resumed: false };
          }
          return openTask(db, taskId, { ...ctx, start: "resume" });
        },
        (r) =>
          !r.launched
            ? `Task #${r.session.taskId} already has a live session; showing it`
            : r.resumed
              ? `Resumed task #${r.session.taskId}'s last conversation (pane ${r.session.tmuxPane})`
              : `Started task #${r.session.taskId} fresh from its saved brief (pane ${r.session.tmuxPane})`,
      ).call(this);
    });

  program
    .command("history <task>")
    .description(
      "Show everything that happened on a task and its subtasks: sessions, checkpoints, handoffs",
    )
    .action(
      action(
        ({ db }, taskArg: string) => {
          const history = getTaskHistory(db, parseId(taskArg));
          return { history, entries: historyEntries(history) };
        },
        (r) => formatHistory(r.history, r.entries),
      ),
    );

  const session = program.command("session").description("Inspect agent sessions");
  session
    .command("list")
    .description("List sessions (live only unless --all)")
    .option("-t, --task <id>", "only this task")
    .option("-a, --all", "include stopped sessions")
    .action(function (this: Command, opts: { task?: string; all?: boolean }) {
      return action(
        ({ db }) =>
          listSessions(db, {
            taskId: opts.task === undefined ? undefined : parseId(opts.task),
            live: !opts.all,
          }).map((s) => ({ ...s, taskTitle: findTask(db, s.taskId)?.title ?? null })),
        (ss) => formatSessions(ss),
      ).call(this);
    });

  // Internal: run in the pane after the agent process exits, however it exits.
  session
    .command("exited <session> [code]", { hidden: true })
    .description("Mark a session stopped after its agent process exits")
    .action(
      action(({ db }, id: string, code?: string) => ({
        updated: endSession(db, id, `process exited${code ? ` (code ${code})` : ""}`),
      })),
    );
}
