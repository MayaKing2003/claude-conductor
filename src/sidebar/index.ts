// `tam sidebar`: runs in the left pane of the workspace's main window.
import { basename } from "node:path";
import { render } from "ink";
import { createElement } from "react";
import {
  ensureWorkspace,
  mainRepoRoot,
  openDb,
  paneInView,
  reconcileSessions,
  resolveDbPath,
  switchToTask,
  workspaceName,
} from "../core";
import { App } from "./App";
import { loadRows } from "./model";

/** How often to check tmux (dead panes, layout) — less often than the DB poll. */
const TMUX_CHECK_MS = 2000;

export async function runSidebar(): Promise<void> {
  const root = mainRepoRoot(process.cwd());
  const dbPath = resolveDbPath(root);
  const db = openDb(dbPath);
  const name = workspaceName(root);

  let lastTmuxCheck = 0;
  const load = () => {
    if (Date.now() - lastTmuxCheck > TMUX_CHECK_MS) {
      lastTmuxCheck = Date.now();
      try {
        reconcileSessions(db);
        ensureWorkspace(root);
      } catch {
        // tmux hiccup; try again next time
      }
    }
    return loadRows(db);
  };
  const inView = () => {
    try {
      return paneInView(name)?.sessionId || undefined;
    } catch {
      return undefined;
    }
  };
  const open = (taskId: number) => {
    switchToTask(db, taskId, { root, dbPath, start: true });
  };

  const app = render(createElement(App, { title: `tam · ${basename(root)}`, load, inView, open }));
  await app.waitUntilExit();
  db.close();
}
