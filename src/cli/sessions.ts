// `baton open`, `baton history`, `baton sessions` (and the older start / switch / resume / session list).
import type { Command } from "commander";
import {
  agentTime,
  type CatchUp,
  catchUp,
  commandsToVerify,
  type Db,
  endSession,
  findTask,
  formatDuration,
  formatMs,
  getActiveSession,
  getLatestCheckpoint,
  getTask,
  getTaskHistory,
  HISTORY_SYMBOL,
  type HistoryEntry,
  historyEntries,
  launchSession,
  listSessions,
  livePaneIds,
  mainRepoRoot,
  markViewed,
  notifyUrl,
  openTask,
  type RecordHit,
  removeLaunchConfig,
  resolveDbPath,
  type Session,
  searchRecord,
  sendPing,
  setNotifyUrl,
  setTaskAgent,
  shortTime,
  snapshotOnEnd,
  startTask,
  statusBadge,
  TamError,
  type TaskHistory,
  type Verification,
  verifyTask,
} from "../core";
import { type InboxItem, inboxQueue, loadRows } from "../sidebar/model";
import { action, EVERYDAY, MORE, parseId } from "./output";
import { bold, colorFor, dim } from "./style";

const KIND_COLOR: Record<HistoryEntry["kind"], keyof typeof colorFor> = {
  created: "gray",
  "session-start": "cyan",
  "session-end": "gray",
  live: "green",
  checkpoint: "magenta",
  verify: "blue",
  handoff: "yellow",
};

/** How a person reads a session status: the same words as the sidebar and `baton list`. */
export const statusWord = (s: Session["status"]) => statusBadge(s).word;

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
      const b = statusBadge(s.status);
      return `${colorFor[b.color](`${b.symbol} ${statusWord(s.status).padEnd(9)}`)} ${dim(`#${s.taskId}`)} ${s.taskTitle ?? ""}  ${dim(`· started ${shortTime(s.startedAt)}, ${tail} · ${s.id}`)}`;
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
      `  ${dim(shortTime(e.at))}  ${"  ".repeat(e.depth)}${colorFor[KIND_COLOR[e.kind]](HISTORY_SYMBOL[e.kind])} ${dim(`#${e.taskId}`)}  ${e.text}`,
  );
  return [bold(header), ...lines].join("\n");
}

interface OpenOpts {
  fresh?: boolean;
  background?: boolean;
  agent?: string;
}

/** `--agent`: switch the task's agent (the record carries over); refuses while one runs. */
function chooseAgent(db: Db, taskId: number, agent: string | undefined): void {
  if (!agent || getTask(db, taskId).agent === agent) return;
  const live = getActiveSession(db, taskId);
  if (live?.tmuxPane && livePaneIds().has(live.tmuxPane)) {
    throw new TamError(
      "CONFLICT",
      `#${taskId}'s ${live.agent} agent is still running`,
      "end it first (exit the agent), then open it with --agent",
    );
  }
  setTaskAgent(db, taskId, agent);
}

interface OpenOutcome {
  session: Session;
  /** A new agent process was started (false: an existing one was shown/found). */
  launched: boolean;
  /** The launch continued the previous conversation. */
  resumed: boolean;
  /** The agent was brought into view. */
  shown: boolean;
  /** What happened since you last looked (shown before the agent comes into view). */
  news: CatchUp;
  /** Set when more agents are running than one person can usually review. */
  warning?: string;
}

/** Past this many running agents, `baton open` suggests reviewing first (TAM_AGENT_LIMIT). */
export function agentLimit(): number {
  const n = Number.parseInt(process.env.TAM_AGENT_LIMIT ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 5;
}

function withNews(
  db: Db,
  taskId: number,
  shown: boolean,
  r: Omit<OpenOutcome, "news" | "warning">,
): OpenOutcome {
  const news = catchUp(db, taskId);
  if (shown) markViewed(db, taskId);
  const running = listSessions(db, { live: true }).length;
  const warning =
    r.launched && running > agentLimit()
      ? `${running} agents are running; most people can keep up with ${agentLimit()} at most. \`baton inbox\` shows what's waiting on you.`
      : undefined;
  return { ...r, news, ...(warning ? { warning } : {}) };
}

/** `baton open`: show the task's agent, starting one (continuing its last conversation) if needed. */
function openCommand(db: Db, taskId: number, opts: OpenOpts): OpenOutcome {
  chooseAgent(db, taskId, opts.agent);
  const news = catchUp(db, taskId); // before anything new happens
  const r = openOnly(db, taskId, opts);
  return { ...withNews(db, taskId, r.shown, r), news };
}

function openOnly(db: Db, taskId: number, opts: OpenOpts): Omit<OpenOutcome, "news" | "warning"> {
  const ctx = { root: mainRepoRoot(process.cwd()), dbPath: resolveDbPath() };
  if (opts.background) {
    let live = getActiveSession(db, taskId);
    // Same check as openTask: a "live" session whose pane is gone (or whose tmux server
    // is gone, e.g. after a reboot) is really stopped.
    if (live && (!live.tmuxPane || !livePaneIds().has(live.tmuxPane))) {
      endSession(db, live.id, "pane gone");
      live = undefined;
    }
    if (live) return { session: live, launched: false, resumed: false, shown: false };
    const r = startTask(db, taskId, { ...ctx, mode: opts.fresh ? "new" : "resume" });
    return { ...r, launched: true, shown: false };
  }
  if (opts.fresh) {
    const { session } = startTask(db, taskId, { ...ctx, mode: "new" });
    openTask(db, taskId, ctx);
    return { session, launched: true, resumed: false, shown: true };
  }
  return { ...openTask(db, taskId, { ...ctx, start: "resume" }), shown: true };
}

function openText(r: OpenOutcome): string {
  return [formatCatchUp(r.news), openLine(r), r.warning ? colorFor.yellow(r.warning) : ""]
    .filter(Boolean)
    .join("\n");
}

function openLine(r: OpenOutcome): string {
  const id = r.session.taskId;
  const where = r.shown ? "" : ` in the background; \`baton open ${id}\` to watch it`;
  if (!r.launched) return `#${id} already has an agent running${r.shown ? "; showing it" : where}`;
  return r.resumed
    ? `Continued #${id}'s last conversation${where}`
    : `Started a new agent on #${id} from its saved brief${where}`;
}

export function registerSessionCommands(program: Command): void {
  program
    .command("open <task>")
    .helpGroup(EVERYDAY)
    .description(
      "Bring a task's agent into view; if it has none, continue its last conversation (or start from its saved brief)",
    )
    .option("-f, --fresh", "start a new conversation from the saved brief instead of continuing")
    .option("-b, --background", "start the agent without bringing it into view")
    .option(
      "--agent <name>",
      "run it with another coding agent from now on: claude, codex, gemini (keeps the task's record)",
    )
    .action(function (this: Command, taskArg: string, opts: OpenOpts) {
      return action(({ db }) => openCommand(db, parseId(taskArg), opts), openText).call(this);
    });

  // ---- older names, kept working but hidden from help ----

  program
    .command("start <task>", { hidden: true })
    .description(
      "Start a new agent for a task without showing it (now: baton open --background --fresh)",
    )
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
            `  view it: baton open ${r.task.id}`,
          ].join("\n"),
      ),
    );

  program
    .command("switch <task>", { hidden: true })
    .description("Bring a task's agent into view (now: baton open)")
    .option("-s, --start", "if it has no agent, resume its last conversation or start one")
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
    .command("resume <task>", { hidden: true })
    .description("Continue a task's last conversation, or --new from its brief (now: baton open)")
    .option("-n, --new", "start a new conversation seeded with the task brief")
    .action(function (this: Command, taskArg: string, opts: { new?: boolean }) {
      return action(
        ({ db }) => openCommand(db, parseId(taskArg), { fresh: opts.new }),
        openText,
      ).call(this);
    });

  program
    .command("history <task>")
    .helpGroup(EVERYDAY)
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

  const listSessionsCommand = (cmd: Command) =>
    cmd
      .option("-t, --task <id>", "only this task")
      .option("-a, --all", "include ended sessions")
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

  program
    .command("why <terms...>")
    .helpGroup(EVERYDAY)
    .description("Search every task's record (decisions first) for words or a file path")
    .option("-n, --limit <n>", "most results to show", "20")
    .action(
      action(
        ({ db }, terms: string[], opts: { limit: string }) => ({
          hits: searchRecord(db, terms, Math.max(1, Number.parseInt(opts.limit, 10) || 20)),
        }),
        (r) => formatHits(r.hits),
      ),
    );

  program
    .command("inbox")
    .helpGroup(EVERYDAY)
    .description(
      "What wants you, in order: agents waiting on you, failed checks, subtasks to land, then news",
    )
    .action(
      action(
        ({ db }) => ({
          items: inboxQueue(loadRows(db)).map((i) => ({
            ...inboxJson(i),
            latest:
              i.reason === "news" ? (catchUp(db, i.row.task.id).entries.at(-1) ?? null) : null,
          })),
        }),
        (r) => formatInbox(r.items),
      ),
    );

  program
    .command("notify [url]")
    .helpGroup(MORE)
    .description(
      "Ping your phone when an agent needs you or a subtask hands back: baton notify https://ntfy.sh/<topic> (--off, --test)",
    )
    .option("--off", "stop sending pings")
    .option("--test", "send a test ping")
    .action(
      action(
        ({ db }, url: string | undefined, opts: { off?: boolean; test?: boolean }) => {
          if (opts.off) setNotifyUrl(db, null);
          else if (url) setNotifyUrl(db, url);
          const sent = opts.test
            ? sendPing(db, {
                kind: "test",
                taskId: 0,
                title: "test",
                message: "Pings from Baton work.",
              })
            : false;
          return { url: notifyUrl(db) ?? null, sent };
        },
        (r) =>
          [
            r.url ? `Pings go to ${r.url}` : "Pings are off (baton notify <url> to turn them on)",
            r.sent ? "Sent a test ping" : "",
          ]
            .filter(Boolean)
            .join("\n"),
      ),
    );

  program
    .command("verify <task>")
    .helpGroup(EVERYDAY)
    .description(
      "Re-run the test commands the agent recorded in its last checkpoint, and record what really happened",
    )
    .option("-t, --timeout <seconds>", "time limit per command", "300")
    .option("--dry-run", "list the commands without running them")
    .action(
      action(
        ({ db, json }, taskArg: string, opts: { timeout: string; dryRun?: boolean }) => {
          const taskId = parseId(taskArg);
          if (opts.dryRun) {
            const cp = getLatestCheckpoint(db, taskId);
            return { dryRun: true as const, commands: cp ? commandsToVerify(cp) : [] };
          }
          const seconds = Number.parseFloat(opts.timeout);
          const v = verifyTask(db, taskId, {
            timeoutMs: (Number.isFinite(seconds) && seconds > 0 ? seconds : 300) * 1000,
            onStart: json
              ? undefined
              : (item, i, n) => process.stderr.write(dim(`[${i + 1}/${n}] ${item.command}\n`)),
          });
          if (v.verdict === "contradicted") process.exitCode = 1;
          return v;
        },
        (r) =>
          "dryRun" in r
            ? r.commands.length
              ? r.commands.map((c) => `${c.command}  ${dim(`(recorded ${c.result})`)}`).join("\n")
              : "nothing to verify"
            : formatVerification(r),
      ),
    );

  listSessionsCommand(
    program
      .command("sessions")
      .helpGroup(MORE)
      .description("List agent sessions: running ones, or with --all ended ones too"),
  );
  const session = program
    .command("session", { hidden: true })
    .description("Agent sessions (see baton sessions)");
  listSessionsCommand(
    session.command("list").description("List sessions (same as baton sessions)"),
  );

  // Internal: run in the pane after the agent process exits, however it exits.
  session
    .command("exited <session> [code]", { hidden: true })
    .description("Mark a session stopped after its agent process exits")
    .action(
      action(({ db }, id: string, code?: string) => {
        try {
          snapshotOnEnd(db, id); // if SessionEnd didn't run (killed agent), save unsaved work now
        } catch {
          // best effort
        }
        const updated = endSession(db, id, `process exited${code ? ` (code ${code})` : ""}`);
        removeLaunchConfig(resolveDbPath(), id); // only needed while the agent ran
        return { updated };
      }),
    );
}

export function formatHits(hits: RecordHit[]): string {
  if (hits.length === 0) return "nothing in the record matches";
  return hits
    .map(
      (h) =>
        `${bold(`#${h.taskId}`)} ${h.taskTitle} ${dim(`· ${h.section} · ${shortTime(h.createdAt)}`)}\n  ${h.text}`,
    )
    .join("\n");
}

const RESULT_MARK = { passed: "✓", failed: "✗", timed_out: "⧗" } as const;

export function formatVerification(v: Verification): string {
  const lines = v.results.map((r) => {
    const color = r.result === "passed" ? colorFor.green : colorFor.red;
    const claim =
      r.claimed === r.result ? dim("as recorded") : bold(`checkpoint said ${r.claimed}`);
    return `${color(`${RESULT_MARK[r.result]} ${r.result.replace("_", " ")}`)}  ${r.command}  ${dim(formatMs(r.durationMs))}  ${claim}`;
  });
  const bad = v.results.filter((r) => r.claimed === "passed" && r.result !== "passed");
  for (const r of bad) {
    if (r.output)
      lines.push(
        dim(
          r.output
            .split("\n")
            .slice(-8)
            .map((l) => `    ${l}`)
            .join("\n"),
        ),
      );
  }
  lines.push(
    v.verdict === "verified"
      ? colorFor.green("✓ verified: the checkpoint's claims hold")
      : colorFor.red("✗ contradicted: something the checkpoint says passed doesn't pass now"),
  );
  return lines.join("\n");
}

/** "Since you last looked (2h ago):" and the news, or nothing when there's none. */
export function formatCatchUp(c: CatchUp, now = new Date().toISOString()): string {
  if (c.entries.length === 0) return "";
  const when = c.viewedAt
    ? `since you last looked (${formatDuration(c.viewedAt, now)} ago)`
    : "since it was created";
  const lines = c.entries
    .slice(-12)
    .map(
      (e) =>
        `  ${colorFor[KIND_COLOR[e.kind]](HISTORY_SYMBOL[e.kind])} ${dim(shortTime(e.at))} ${e.depth ? dim(`#${e.taskId} `) : ""}${e.text}`,
    );
  const more =
    c.entries.length > 12
      ? [dim(`  … ${c.entries.length - 12} earlier (baton history ${c.taskId})`)]
      : [];
  return [bold(`#${c.taskId}: ${c.entries.length} new ${when}`), ...more, ...lines].join("\n");
}

function inboxJson(i: InboxItem) {
  return {
    taskId: i.row.task.id,
    title: i.row.task.title,
    reason: i.reason,
    waitingSince: i.reason === "needs-you" ? i.row.statusSince : null,
    unseen: i.row.unseen,
  };
}

export function formatInbox(
  items: (ReturnType<typeof inboxJson> & { latest: HistoryEntry | null })[],
  now = new Date().toISOString(),
): string {
  if (items.length === 0) return "Nothing needs you. Inbox zero.";
  return items
    .map((i) => {
      const head = `#${i.taskId} ${i.title}`;
      if (i.reason === "needs-you") {
        const wait = i.waitingSince ? ` for ${formatDuration(i.waitingSince, now)}` : "";
        return `${colorFor.red("!")} ${bold(head)}  ${colorFor.red(`needs you${wait}`)}  ${dim(`baton open ${i.taskId}`)}`;
      }
      if (i.reason === "land") {
        return `${colorFor.green("⇡")} ${bold(head)}  ${colorFor.green("ready to land")}  ${dim(`baton land ${i.taskId}`)}`;
      }
      if (i.reason === "checks-fail") {
        return `${colorFor.red("✗")} ${bold(head)}  ${colorFor.red("checks fail")}  ${dim(`baton verify ${i.taskId}`)}`;
      }
      const latest = i.latest ? `\n    ${dim(`latest: ${i.latest.text}`)}` : "";
      return `${colorFor.cyan("•")} ${bold(head)}  ${colorFor.cyan(`${i.unseen} new`)}  ${dim(`baton open ${i.taskId}`)}${latest}`;
    })
    .join("\n");
}
