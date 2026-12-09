// `tam sidebar`: runs in the left pane of the workspace's main window.
import { basename } from "node:path";
import { render } from "ink";
import { createElement } from "react";
import {
  ensureWorkspace,
  getTaskHistory,
  historyEntries,
  mainRepoRoot,
  openDb,
  openTask,
  paneInView,
  reconcileSessions,
  resolveDbPath,
  workspaceName,
} from "../core";
import { App } from "./App";
import { loadRows, type RowFilter } from "./model";

/** How often to check tmux (dead panes, layout) — less often than the DB poll. */
const TMUX_CHECK_MS = 2000;

export async function runSidebar(): Promise<void> {
  const root = mainRepoRoot(process.cwd());
  const dbPath = resolveDbPath(root);
  const db = openDb(dbPath);
  const name = workspaceName(root);

  let lastTmuxCheck = 0;
  const load = (filter: RowFilter) => {
    if (Date.now() - lastTmuxCheck > TMUX_CHECK_MS) {
      lastTmuxCheck = Date.now();
      try {
        reconcileSessions(db);
        ensureWorkspace(root);
      } catch {
        // tmux hiccup; try again next time
      }
    }
    return loadRows(db, filter);
  };
  const inView = () => {
    try {
      return paneInView(name)?.sessionId || undefined;
    } catch {
      return undefined;
    }
  };
  const open = (taskId: number) => {
    openTask(db, taskId, { root, dbPath, start: "resume" });
  };

  const history = (taskId: number) => historyEntries(getTaskHistory(db, taskId));

  const props = { title: `tam · ${basename(root)}`, load, inView, open, history };
  let epoch = 0;
  // One row short of the pane: a frame as tall as the terminal makes Ink clear the screen
  // on every repaint (flicker).
  const height = () => Math.max(10, (process.stdout.rows || 24) - 1);
  const app = render(createElement(App, { ...props, epoch, height: height() }));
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
