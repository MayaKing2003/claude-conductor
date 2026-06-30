import { useState } from "react";

const TITLE_MAX = 50;

interface Props {
  takenTitles: string[];
  onCancel: () => void;
  onCreate: (title: string, description: string) => void;
  onGenerate: (title: string) => void;
  onAutoGenerate: () => void;
  onUpload: (title: string, file: File) => void;
}

export function NewGoalModal({ takenTitles, onCancel, onCreate, onGenerate, onAutoGenerate, onUpload }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");

  const trimmed = title.trim();
  const duplicate = trimmed.length > 0 && takenTitles.includes(trimmed.toLowerCase());
  const titleOk = trimmed.length > 0 && !duplicate;

  return (
    <div className="overlay" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>New goal</h2>

        <div className="auto-goal">
          <button className="approve" onClick={onAutoGenerate}>
            ✨ Generate from current exploration
          </button>
          <span className="muted small">
            No title needed — the conductor explores your project now and proposes the whole goal, then opens it.
          </span>
        </div>

        <div className="modal-or">or define it yourself</div>

        <label>
          <span className="label-row">
            Goal title <em className="counter">{title.length}/{TITLE_MAX}</em>
          </span>
          <input
            autoFocus
            value={title}
            maxLength={TITLE_MAX}
            placeholder="short, unique label — becomes the folder name"
            onChange={(e) => setTitle(e.target.value)}
          />
          {duplicate && <span className="field-error">A goal with this title already exists.</span>}
        </label>

        <label>
          <span className="label-row">Goal description</span>
          <textarea
            value={description}
            rows={5}
            placeholder="What's the goal? The conductor researches it read-only and drafts a plan with suggested subtasks."
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <div className="modal-alt">
          <button
            className="ghost"
            disabled={!titleOk}
            title={!titleOk ? "Enter a unique title first" : ""}
            onClick={() => onGenerate(trimmed)}
          >
            ⟳ Generate goal from exploration
          </button>
          <label className={`file-upload ${!titleOk ? "disabled" : ""}`}>
            ⬆ Upload a file as context
            <input
              type="file"
              disabled={!titleOk}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && titleOk) onUpload(trimmed, f);
                e.target.value = "";
              }}
            />
          </label>
        </div>
        <p className="muted small">
          Generate / upload don’t need a description — both still create the goal and open it. Uploads can be any file
          the conductor can read (text, md, code, PDF, images).
        </p>

        <div className="actions">
          <button className="ghost" onClick={onCancel}>
            Cancel
          </button>
          <button className="approve" disabled={!titleOk || !description.trim()} onClick={() => onCreate(trimmed, description.trim())}>
            Create goal
          </button>
        </div>
      </div>
    </div>
  );
}
