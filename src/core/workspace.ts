// The tmux workspace: one tmux session per repository.
//
//   window "main":  [ sidebar | <pane in view> ]
//   window "a<N>":  one hidden window per other agent
//
// Panes are identified by pane options rather than position:
//   @tam_role = sidebar | home | agent     @tam_session = <session id> (agents only)
// Bringing an agent into view swaps its pane with whatever is on the right of "main".
import { spawnSync } from "node:child_process";
import { TAM_BIN } from "./launch";
import { ensureSession, hasSession, setPaneRole, shQuote, tmux, workspaceName } from "./tmux";

export const SIDEBAR_WIDTH = 34;
export const MAIN_WINDOW = "main";

export interface PaneInfo {
  id: string;
  window: string;
  role: string;
  sessionId: string;
}

/** All panes in the workspace, with their tam role. */
export function listWorkspacePanes(name: string): PaneInfo[] {
  if (!hasSession(name)) return [];
  const out = tmux(
    "list-panes",
    "-s",
    "-t",
    `=${name}`,
    "-F",
    "#{pane_id}\t#{window_name}\t#{@tam_role}\t#{@tam_session}",
  );
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id = "", window = "", role = "", sessionId = ""] = line.split("\t");
      return { id, window, role, sessionId };
    });
}

function mainPanes(name: string): PaneInfo[] {
  return listWorkspacePanes(name).filter((p) => p.window === MAIN_WINDOW);
}

function sidebarCommand(): string {
  return [process.execPath, TAM_BIN, "sidebar"].map(shQuote).join(" ");
}

/**
 * Make sure the workspace exists and "main" has a sidebar on the left and a pane on the
 * right. Idempotent; also repairs the layout after the pane in view has exited.
 * Returns the tmux session name.
 */
export function ensureWorkspace(root: string, opts: { sidebar?: boolean } = {}): string {
  const name = workspaceName(root);
  ensureSession(name, root, MAIN_WINDOW);
  // A session created by `tam open --background` has a plain "main" window; adopt its pane as home.
  let panes = mainPanes(name);
  if (panes.length === 0) {
    tmux("new-window", "-d", "-t", `=${name}:`, "-n", MAIN_WINDOW, "-c", root);
    panes = mainPanes(name);
  }
  for (const p of panes) if (!p.role) setPaneRole(p.id, "home");
  panes = mainPanes(name);

  const wantSidebar = opts.sidebar ?? true;
  let sidebar = panes.find((p) => p.role === "sidebar");
  if (!sidebar && wantSidebar) {
    const anchor = panes[0] as PaneInfo;
    const id = tmux(
      "split-window",
      "-h",
      "-b",
      "-d",
      "-l",
      String(SIDEBAR_WIDTH),
      "-t",
      anchor.id,
      "-P",
      "-F",
      "#{pane_id}",
      "-c",
      root,
      sidebarCommand(),
    ).trim();
    setPaneRole(id, "sidebar");
    sidebar = { id, window: MAIN_WINDOW, role: "sidebar", sessionId: "" };
  }

  // Exactly one pane should sit to the right of the sidebar.
  const right = mainPanes(name).filter((p) => p.role !== "sidebar");
  if (right.length === 0) {
    const id = tmux(
      "split-window",
      "-h",
      "-d",
      "-t",
      (sidebar as PaneInfo).id,
      "-P",
      "-F",
      "#{pane_id}",
      "-c",
      root,
    ).trim();
    setPaneRole(id, "home");
  }
  if (sidebar) tmux("resize-pane", "-t", sidebar.id, "-x", String(SIDEBAR_WIDTH));
  return name;
}

/** The pane currently in view on the right of "main". */
export function paneInView(name: string): PaneInfo | undefined {
  return mainPanes(name).find((p) => p.role !== "sidebar");
}

/** Attach to (or, from inside tmux, switch to) the workspace. Blocks until detach. */
export function attachWorkspace(name: string): void {
  const args = process.env.TMUX
    ? ["switch-client", "-t", `=${name}`]
    : ["attach-session", "-t", `=${name}`];
  const socket = process.env.TAM_TMUX_SOCKET;
  spawnSync(process.env.TAM_TMUX_BIN ?? "tmux", [...(socket ? ["-L", socket] : []), ...args], {
    stdio: "inherit",
  });
}

/**
 * Bring `paneId` into view on the right of "main" by swapping it with the pane there.
 * The swapped-out pane takes the incoming pane's place in its hidden window, which is
 * renamed to `hiddenName(swappedOut)`. Focus moves to the pane.
 */
export function showPane(
  name: string,
  paneId: string,
  hiddenName: (swappedOut: PaneInfo) => string,
): void {
  const inView = paneInView(name);
  if (inView && inView.id !== paneId) {
    tmux("swap-pane", "-d", "-s", paneId, "-t", inView.id);
    tmux("rename-window", "-t", inView.id, hiddenName(inView));
  }
  const sidebar = mainPanes(name).find((p) => p.role === "sidebar");
  if (sidebar) tmux("resize-pane", "-t", sidebar.id, "-x", String(SIDEBAR_WIDTH));
  tmux("select-window", "-t", `=${name}:${MAIN_WINDOW}`);
  tmux("select-pane", "-t", paneId);
}
