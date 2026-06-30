import type { OpenSubtask } from "../types";

interface Props {
  /** Suggested subtasks of the selected goal. */
  suggestions: { title: string; description: string }[];
  /** Lowercased titles already planned (saved or open) for the selected goal. */
  plannedTitles: Set<string>;
  /** Subtasks open in some terminal, across goals. */
  openSubtasks: OpenSubtask[];
  onPlanSuggestion: (title: string) => void;
  onPlanSubtask: () => void;
}

export function Subtasks({ suggestions, plannedTitles, openSubtasks, onPlanSuggestion, onPlanSubtask }: Props) {
  return (
    <section className="panel subtasks">
      <h2>Subtasks</h2>

      <h3 className="subhead">Suggested</h3>
      {suggestions.length === 0 ? (
        <p className="muted">No suggested subtasks for this goal.</p>
      ) : (
        <ul className="suggested">
          {suggestions.map((s) => {
            const planned = plannedTitles.has(s.title.toLowerCase());
            return (
              <li key={s.title}>
                <div className="sg-main">
                  <strong>{s.title}</strong>
                  {s.description && <div className="muted small">{s.description}</div>}
                </div>
                {planned ? (
                  <span className="badge">planned</span>
                ) : (
                  <button className="mini" onClick={() => onPlanSuggestion(s.title)}>
                    Plan
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="subhead-row">
        <h3 className="subhead">Open {openSubtasks.length ? `(${openSubtasks.length})` : ""}</h3>
        <button className="mini" onClick={onPlanSubtask}>
          Plan subtask…
        </button>
      </div>
      {openSubtasks.length === 0 ? (
        <p className="muted">None being planned right now.</p>
      ) : (
        <ul className="open">
          {openSubtasks.map((s) => (
            <li key={s.goalSlug + "/" + s.subtaskSlug}>
              {s.title} <span className="muted">→ {s.goalTitle}</span>
              {s.open ? " (open goal)" : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
