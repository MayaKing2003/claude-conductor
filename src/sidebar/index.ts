// `baton sidebar`: runs in the left pane of the workspace's main window.
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { render } from "ink";
import { createElement } from "react";
import {
  activeRun,
  catchUp,
  checkStep,
  createTask,
  detachWorkspace,
  ensureWorkspace,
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
  reconcileSessions,
  resolveDbPath,
  resolveFlow,
  startReadyTasks,
  stopTask,
  TAM_BIN,
  workspaceName,
} from "../core";
import { App, type CreateInput } from "./App";
import { createRowCache, type RowFilter } from "./model";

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
      ensureWorkspace(root);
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

  const props = {
    title: `baton · ${basename(root)}`,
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
        .map((s) => ({ name: s.name, summary: s.description.split(/(?<=\.)\s/)[0] ?? "" })),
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
  // ctrl+c detaches (like q) instead of killing the sidebar
  // interactive: the sidebar always runs in a tmux pane; without this, Ink draws nothing
  // until exit whenever CI is set in the environment (e.g. inherited by the tmux server)
  const app = render(createElement(App, { ...props, epoch, height: height() }), {
    exitOnCtrlC: false,
    interactive: true,
  });
  // When tmux resizes the pane (layout changes, window resize), Ink can leave stale
  // frames behind; wipe the screen and repaint from scratch.
  process.stdout.on("resize", () => {
    app.clear();
    process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
    app.rerender(createElement(App, { ...props, epoch: ++epoch, height: height() })); // new prop: forces a paint
  });
  await app.waitUntilExit();
  db.close();
}
