import { useState } from "react";
import type { GoalMeta } from "../protocol.js";
import { NewGoalModal } from "./NewGoalModal.js";

interface Props {
  connected: boolean;
  goals: GoalMeta[];
  activeGoal: { slug: string; title: string } | null;
  status: string;
  onCreateGoal: (title: string, description: string) => void;
  onAutoGoal: () => void;
  onUploadGoal: (title: string, file: File) => void;
  onOpenGoal: (slug: string) => void;
  onCloseGoal: () => void;
  onDeleteGoal: (slug: string) => void;
  onResume: () => void;
}

function when(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleString();
}

export function HomePage({
  connected,
  goals,
  activeGoal,
  status,
  onCreateGoal,
  onAutoGoal,
  onUploadGoal,
  onOpenGoal,
  onCloseGoal,
  onDeleteGoal,
  onResume,
}: Props) {
  const [modalOpen, setModalOpen] = useState(false);
  const takenTitles = goals.map((g) => g.title.toLowerCase());

  return (
    <div className="home">
      <div className="home-head">
        <h2>Goals</h2>
        <button onClick={() => setModalOpen(true)} disabled={!connected || !!activeGoal}>
          + New goal
        </button>
      </div>

      {status && <p className="status">{status}</p>}

      {activeGoal && (
        <div className="open-banner">
          <span>
            Currently open: <strong>{activeGoal.title}</strong> — only one goal runs at a time.
          </span>
        </div>
      )}

      {goals.length === 0 ? (
        <p className="muted">No goals yet. Click “+ New goal” to start one.</p>
      ) : (
        <ul className="goal-list">
          {goals.map((g) => {
            const isOpen = activeGoal?.slug === g.slug;
            const otherOpen = !!activeGoal && !isOpen;
            return (
              <li key={g.slug} className={`goal-row ${isOpen ? "active" : ""}`}>
                <div className="goal-row-main">
                  <strong>{g.title}</strong>
                  <div className="goal-row-meta">
                    {isOpen ? "● open · " : ""}
                    {g.subtaskCount} subtask{g.subtaskCount === 1 ? "" : "s"}
                    {when(g.createdAt) ? ` · ${when(g.createdAt)}` : ""}
                  </div>
                </div>
                <div className="goal-row-actions">
                  <button
                    className="small-btn"
                    onClick={() => (isOpen ? onResume() : onOpenGoal(g.slug))}
                    disabled={otherOpen}
                    title={otherOpen ? "Close the open goal first" : ""}
                  >
                    {isOpen ? "Resume →" : "Open"}
                  </button>
                  <button
                    className="close small-btn"
                    onClick={onCloseGoal}
                    disabled={!isOpen}
                    title={isOpen ? "Close & save this goal" : "Only the open goal can be closed"}
                  >
                    Close
                  </button>
                  <button
                    className="ghost small-btn danger"
                    disabled={isOpen}
                    title={isOpen ? "Close the goal before deleting it" : "Delete this goal and its history"}
                    onClick={() => {
                      if (confirm(`Delete goal "${g.title}" and all its saved history? This cannot be undone.`))
                        onDeleteGoal(g.slug);
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {modalOpen && (
        <NewGoalModal
          takenTitles={takenTitles}
          onCancel={() => setModalOpen(false)}
          onCreate={(title, description) => {
            onCreateGoal(title, description);
            setModalOpen(false);
          }}
          onGenerate={(title) => {
            onCreateGoal(title, "");
            setModalOpen(false);
          }}
          onAutoGenerate={() => {
            onAutoGoal();
            setModalOpen(false);
          }}
          onUpload={(title, file) => {
            onUploadGoal(title, file);
            setModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
