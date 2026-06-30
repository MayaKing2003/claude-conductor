import type { ActivityEntry } from "../App.js";

interface Props {
  activity?: ActivityEntry;
  now: number;
  onCancel: (id: string) => void;
}

/** Shows a running command's elapsed time + a Cancel control, or the last result. */
export function ActivityBadge({ activity, now, onCancel }: Props) {
  if (!activity) return null;

  if (activity.running) {
    const sec = Math.max(0, Math.round((now - activity.running.startedAt) / 1000));
    return (
      <span className="activity running" title={activity.running.label}>
        ⏳ {activity.running.label} · {sec}s
        <button className="cancel-cmd" title="Cancel command" onClick={() => onCancel(activity.running!.id)}>
          ✕
        </button>
      </span>
    );
  }

  if (activity.last) {
    const { durationMs, outputTokens, status } = activity.last;
    const mark = status === "ok" ? "✓" : status === "cancelled" ? "⊘" : "⚠";
    return (
      <span className={`activity last ${status}`}>
        {mark} {(durationMs / 1000).toFixed(1)}s · {outputTokens} tok
      </span>
    );
  }
  return null;
}
