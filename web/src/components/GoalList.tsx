import type { GoalMeta } from "../types";

interface Props {
  goals: GoalMeta[];
  selected: string | null;
  openSlug: string | null;
  onSelect: (slug: string) => void;
  onOpen: (g: GoalMeta) => void;
  onClose: () => void;
}

export function GoalList({ goals, selected, openSlug, onSelect, onOpen, onClose }: Props) {
  return (
    <section className="panel goal-list">
      <h2>Goals</h2>
      {goals.length === 0 && <p className="muted">No goals yet — “New goal &amp; plan”.</p>}
      <ul>
        {goals.map((g) => (
          <li key={g.slug} className={`${g.slug === selected ? "selected" : ""} ${g.open ? "open" : ""}`}>
            <button className="goal-pick" onClick={() => onSelect(g.slug)}>
              <span className={`badge stage-${g.stage.toLowerCase()}`}>{g.stage}</span>
              <span className="goal-title">{g.title}</span>
              <span className="goal-meta">
                {g.open ? "● open · " : ""}
                {g.branch ? `⎇ ${g.branch} · ` : ""}
                {g.subtaskCount} sub
              </span>
            </button>
            {g.open ? (
              <button className="mini" onClick={onClose}>
                Close
              </button>
            ) : (
              <button className="mini" onClick={() => onOpen(g)} disabled={!!openSlug} title={openSlug ? "Close the open goal first" : "Open this goal"}>
                Open
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
