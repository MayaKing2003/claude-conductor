import { useState } from "react";

const TITLE_MAX = 50;

interface Props {
  onCancel: () => void;
  onCreate: (title: string, description: string) => void;
}

export function NewSubtaskModal({ onCancel, onCreate }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const canCreate = title.trim().length > 0 && description.trim().length > 0;

  return (
    <div className="overlay" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>New subtask</h2>

        <label>
          <span className="label-row">
            Title <em className="counter">{title.length}/{TITLE_MAX}</em>
          </span>
          <input
            autoFocus
            value={title}
            maxLength={TITLE_MAX}
            placeholder="short label — becomes subtasks/&lt;slug&gt;.md"
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label>
          <span className="label-row">Description (sent to the conductor)</span>
          <textarea
            value={description}
            rows={6}
            placeholder="What should this explorer investigate? The conductor turns this + its own context into a full brief."
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <div className="actions">
          <button className="ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="approve"
            disabled={!canCreate}
            onClick={() => onCreate(title.trim(), description.trim())}
          >
            Create subtask
          </button>
        </div>
      </div>
    </div>
  );
}
