import type { Suggestion } from "../protocol.js";

interface Props {
  suggestions: Suggestion[];
  onAccept: (s: Suggestion) => void;
  onReject: (s: Suggestion) => void;
}

export function SuggestedSubtasks({ suggestions, onAccept, onReject }: Props) {
  if (suggestions.length === 0) return null;
  return (
    <div className="suggestions-inline">
      <h3>Suggested subtasks</h3>
      <ul className="suggestion-list">
        {suggestions.map((s, i) => (
          <li key={`${s.title}-${i}`} className="suggestion">
            <button
              className="suggestion-x"
              title="Dismiss"
              aria-label="Dismiss suggestion"
              onClick={() => onReject(s)}
            >
              ✕
            </button>
            <div className="suggestion-main">
              <strong>{s.title}</strong>
              {s.description && <div className="suggestion-desc">{s.description}</div>}
            </div>
            <button className="save small-btn begin-task" onClick={() => onAccept(s)}>
              Begin task
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
