// `tandem sidebar`: runs in the left pane of the workspace's main window.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Command } from "commander";
import { render } from "ink";
import { createElement } from "react";
import {
  activeRun,
  bugLogPath,
  catchUp,
  checkStep,
  configDir,
  createTask,
  detachWorkspace,
  ensureWorkspace,
  firstSentence,
  focusPaneInView,
  getTaskHistory,
  historyEntries,
  listSkills,
  mainRepoRoot,
  markViewed,
  openDb,
  openTask,
  paneInView,
  pruneLaunchConfigs,
  readSettings,
  reconcileSessions,
  resolveDbPath,
  resolveFlow,
  STYLE_FILE,
  startReadyTasks,
  stopTask,
  TAM_BIN,
  toggleSetting,
  workspaceName,
} from "../core";
import { App, type CreateInput } from "./App";
import { createRowCache, type RowFilter } from "./model";
import { mouseInput } from "./mouse";
import type { CommandHelp, CustomFile } from "./Settings";

/** Every visible command and subcommand, from the CLI's own definitions. */
export function commandList(program: Command): CommandHelp[] {
  const out: CommandHelp[] = [];
  const walk = (cmd: Command, prefix: string) => {
    for (const c of cmd.commands) {
      if ((c as unknown as { _hidden?: boolean })._hidden) continue;
      const name = `${prefix}${c.name()}`;
      out.push({ name, description: c.description().split("\n")[0] ?? "" });
      walk(c, `${name} `);
    }
  };
  walk(program, "");
  return out.filter((c) => c.name !== "help");
}

/** The files people edit to make Tandem their own (repo files relative, yours from ~). */
export function customFiles(home = homedir()): CustomFile[] {
  const cfg = configDir();
  const mine = (p: string) => (p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
  return [
    { path: mine(join(cfg, "config.json")), what: "settings, flows, skills turned off" },
    { path: mine(join(cfg, "skills")), what: "your skills (tandem skills edit)" },
    { path: mine(join(cfg, "style.md")), what: "your starter style guide" },
    { path: STYLE_FILE, what: "this repo's style guide" },
    { path: ".tandem/deploy.md", what: "this repo's deploy steps" },
    { path: "CLAUDE.md", what: "what agents read first here" },
    { path: mine(bugLogPath()), what: "the bug log (tandem bugs)" },
  ];
}

/** How often to check tmux (dead panes, layout) — less often than the DB poll. */
const TMUX_CHECK_MS = 2000;
/** Reload at least this often so durations ("idle for 4m") stay current. */
const DURATION_TICK_MS = 15_000;

export async function runSidebar(): Promise<void> {
  const root = mainRepoRoot(process.cwd());
  const dbPath = resolveDbPath(root);
  const db = openDb(dbPath);
  const name = workspaceName(root);

  const rows = createRowCache(db, DURATION_TICK_MS);
  try {
    pruneLaunchConfigs(db, dbPath); // configs left by agents that ended while tam wasn't looking
  } catch {
    // best effort
  }
  let lastTmuxCheck = 0;
  let viewing: string | undefined;
  const checkTmux = () => {
    lastTmuxCheck = Date.now();
    try {
      if (reconcileSessions(db).length) rows.invalidate();
      // chains whose wait ended while no hook or command was around to start them
      if (startReadyTasks(db, { root, dbPath }).length) rows.invalidate();
      ensureWorkspace(root, { keys: false }); // `tandem ui` installed them
      viewing = paneInView(name)?.sessionId || undefined;
    } catch {
      // tmux hiccup; try again next time
    }
  };
  const load = (filter: RowFilter) => {
    if (Date.now() - lastTmuxCheck > TMUX_CHECK_MS) checkTmux();
    const loaded = rows.load(filter);
    // You're watching this agent, so whatever it just did isn't news to you.
    const watched = viewing
      ? loaded.find((r) => r.kind === "task" && r.sessionId === viewing && r.unseen > 0)
      : undefined;
    if (watched?.kind !== "task") return loaded;
    markViewed(db, watched.task.id);
    rows.invalidate();
    return rows.load(filter);
  };
  const inView = () => viewing;
  const open = (taskId: number) => {
    rows.invalidate();
    openTask(db, taskId, { root, dbPath, start: "resume" });
    markViewed(db, taskId);
    checkTmux(); // the pane in view just changed
  };

  const history = (taskId: number) => historyEntries(getTaskHistory(db, taskId));
  const catchUpFor = (taskId: number) => catchUp(db, taskId).entries;

  const create = (input: CreateInput) => {
    const task = createTask(db, input);
    rows.invalidate();
    return task.id;
  };
  // BEL makes tmux flag the window (and many terminals notify). TAM_BELL=0 turns it off.
  const bell = process.env.TAM_BELL === "0" ? undefined : () => process.stdout.write("\x07");

  // Commands that type into an agent wait for it to confirm; run them in their own process
  // so the sidebar never freezes (mistakes are caught by the checks before each call).
  const background = (...args: string[]) => {
    spawn(process.execPath, [TAM_BIN, ...args], {
      cwd: root,
      detached: true,
      stdio: "ignore",
    }).unref();
    rows.invalidate();
  };

  const { buildProgram } = await import("../cli/index");
  const commands = commandList(buildProgram());
  const mouse = process.env.TAM_MOUSE === "0" || !process.stdin.isTTY ? undefined : mouseInput();

  const props = {
    title: `tandem · ${basename(root)}`,
    settings: {
      read: readSettings,
      toggle: (name: "bugs" | "history" | "rollover", at?: number) => {
        toggleSetting(name, at);
      },
      commands: () => commands,
      files: () => customFiles(),
    },
    clicks: mouse?.onClick,
    load,
    inView,
    open,
    history,
    catchUp: catchUpFor,
    create,
    bell,
    focusAgent: () => focusPaneInView(name),
    stop: (taskId: number) => {
      rows.invalidate();
      stopTask(db, taskId);
      checkTmux(); // the right pane may need replacing
    },
    detach: () => detachWorkspace(name),
    skills: () =>
      listSkills()
        .filter((s) => s.enabled)
        .map((s) => ({ name: s.name, summary: firstSentence(s.description) })),
    runStep: (taskId: number, skill: string) => {
      checkStep(db, taskId, skill);
      background("step", String(taskId), skill);
    },
    flow: {
      skills: () => resolveFlow().skills,
      start: (taskId: number) => {
        checkStep(db, taskId, resolveFlow().skills[0] as string);
        background("flow", String(taskId));
      },
      resume: (taskId: number) => {
        const run = activeRun(db, taskId);
        if (run) checkStep(db, taskId, run.skills[run.position] as string);
        background("flow", "resume", String(taskId));
      },
    },
  };
  let epoch = 0;
  // One row short of the pane: a frame as tall as the terminal makes Ink clear the screen
  // on every repaint (flicker).
  const height = () => Math.max(10, (process.stdout.rows || 24) - 1);
  // ctrl+c never kills the sidebar: like q, it detaches from the list and backs out of a
  // panel, prompt or text field (App handles it)
  // interactive: the sidebar always runs in a tmux pane; without this, Ink draws nothing
  // until exit whenever CI is set in the environment (e.g. inherited by the tmux server)
  mouse?.enable();
  const app = render(createElement(App, { ...props, epoch, height: height() }), {
    exitOnCtrlC: false,
    interactive: true,
    ...(mouse ? { stdin: mouse.stdin } : {}),
  });
  // When tmux resizes the pane (layout changes, window resize), Ink can leave stale
  // frames behind; wipe the screen and repaint from scratch.
  process.stdout.on("resize", () => {
    app.clear();
    process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
    app.rerender(createElement(App, { ...props, epoch: ++epoch, height: height() })); // new prop: forces a paint
  });
  await app.waitUntilExit();
  mouse?.disable();
  db.close();
}
