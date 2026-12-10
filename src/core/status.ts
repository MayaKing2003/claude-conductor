// How a task's state reads to a person, shared by the sidebar and CLI output.
import type { SessionStatus, TaskLifecycle } from "./types";

export type BadgeColor = "red" | "green" | "yellow" | "cyan" | "gray";

export interface Badge {
  /** Symbol + word, e.g. "● working". */
  text: string;
  symbol: string;
  word: string;
  color: BadgeColor;
}

const b = (symbol: string, word: string, color: BadgeColor): Badge => ({
  text: `${symbol} ${word}`,
  symbol,
  word,
  color,
});

/**
 * A task's live session status, or its lifecycle if it isn't open. "waiting" is the one
 * that needs the user.
 */
export function statusBadge(
  status: SessionStatus | null,
  lifecycle: TaskLifecycle = "open",
): Badge {
  if (lifecycle === "closed") return b("✓", "done", "gray");
  if (lifecycle === "archived") return b("▪", "archived", "gray");
  switch (status) {
    case "waiting":
      return b("!", "needs you", "red");
    case "working":
      return b("●", "working", "green");
    case "idle":
      return b("○", "idle", "yellow");
    case "starting":
      return b("◌", "starting", "cyan");
    case "unknown":
      return b("?", "unknown", "gray");
    case "stopped":
      return b("■", "ended", "gray");
    default:
      return b("·", "no agent", "gray");
  }
}
