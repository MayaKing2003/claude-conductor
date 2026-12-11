// Thin wrapper over the tmux CLI.
//
// Workspace layout (one tmux session per repository):
//   window "main"  — pane 0: sidebar, pane 1: the agent currently in view
//   window "a<N>"  — one hidden window per other agent; selecting it swaps panes into "main"
//
// TAM_TMUX_SOCKET selects a private tmux server (`tmux -L <name>`), used by tests so they
// never touch the user's own tmux sessions. TAM_TMUX_BIN overrides the tmux executable.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { TamError } from "./errors";

function baseArgs(): string[] {
  const socket = process.env.TAM_TMUX_SOCKET;
  return socket ? ["-L", socket] : [];
}

export function tmux(...args: string[]): string {
  try {
    return execFileSync(process.env.TAM_TMUX_BIN ?? "tmux", [...baseArgs(), ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch (err) {
    const e = err as { code?: string; stderr?: string };
    if (e.code === "ENOENT") {
      throw new TamError("INTERNAL", "tmux is not installed", "install it: brew install tmux");
    }
    throw new TamError("INTERNAL", `tmux ${args[0]} failed: ${(e.stderr ?? String(err)).trim()}`);
  }
}

/** tmux session name for a repository root: readable + short hash so names never collide. */
export function workspaceName(repoRoot: string): string {
  const slug = basename(repoRoot)
    .replace(/[^A-Za-z0-9_-]/g, "-")
    .slice(0, 24);
  const hash = createHash("sha1").update(repoRoot).digest("hex").slice(0, 6);
  return `tandem-${slug}-${hash}`;
}

/** The name tam used before the rename to Tandem; such sessions are renamed on first use. */
const legacyName = (name: string) => name.replace(/^tandem-/, "tam-");

export function hasSession(name: string): boolean {
  try {
    tmux("has-session", "-t", `=${name}`);
    return true;
  } catch {
    return false;
  }
}

/** Create a detached tmux session if it doesn't exist (adopting a pre-rename one). */
export function ensureSession(name: string, cwd: string, firstWindow = "main"): void {
  if (hasSession(name)) return;
  const old = legacyName(name);
  if (old !== name && hasSession(old)) {
    tmux("rename-session", "-t", `=${old}`, name); // pane ids survive, so agents stay tracked
    return;
  }
  tmux("new-session", "-d", "-s", name, "-n", firstWindow, "-c", cwd);
}

export interface NewPaneOptions {
  session: string;
  windowName: string;
  cwd: string;
  /** Shell command line to run in the pane. */
  command: string;
  env?: Record<string, string>;
}

/** Open a hidden window running `command`; returns its pane id (e.g. "%12"). */
export function newHiddenPane(o: NewPaneOptions): string {
  const envArgs = Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return tmux(
    "new-window",
    "-d",
    "-P",
    "-F",
    "#{pane_id}",
    "-t",
    `=${o.session}:`,
    "-n",
    o.windowName,
    "-c",
    o.cwd,
    ...envArgs,
    o.command,
  ).trim();
}

/** Tag a pane with its tam role (and agent session id) via pane options. */
export function setPaneRole(paneId: string, role: string, sessionId?: string): void {
  tmux("set-option", "-p", "-t", paneId, "@tam_role", role);
  if (sessionId) tmux("set-option", "-p", "-t", paneId, "@tam_session", sessionId);
}

export function tmuxServerRunning(): boolean {
  try {
    tmux("list-sessions", "-F", "#{session_id}");
    return true;
  } catch {
    return false;
  }
}

/** Pane ids that currently exist on the tmux server. */
export function livePaneIds(): Set<string> {
  try {
    return new Set(tmux("list-panes", "-a", "-F", "#{pane_id}").split("\n").filter(Boolean));
  } catch {
    return new Set();
  }
}

export function killPane(paneId: string): void {
  try {
    tmux("kill-pane", "-t", paneId);
  } catch {
    // already gone
  }
}

/** Quote a string for POSIX sh. */
export function shQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
