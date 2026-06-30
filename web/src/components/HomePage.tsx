import { useState } from "react";
import type { GoalMeta, Stage } from "../protocol.js";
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
  onAdvanceStage: (slug: string) => void;
  onBackStage: (slug: string) => void;
  onResume: () => void;
}

const STAGE_ORDER: Stage[] = ["Plan", "Write", "Test", "Deploy"];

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
  onAdvanceStage,
  onBackStage,
  onResume,
}: Props) {
  const [modalOpen, setModalOpen] = useState(false);
  const takenTitles = goals.map((g) => g.title.toLowerCase());
  const advancing = goals.find((g) => g.stage !== "Plan") ?? null;

  return (
    <div className="home">
      <div className="home-head">
        <h2>Goals</h2>
        <button onClick={() => setModalOpen(true)} disabled={!connected}>
          + New goal
        </button>
      </div>

      {status && <p className="status">{status}</p>}

      {advancing && (
        <div className="open-banner">
          <span>
            <strong>{advancing.title}</strong> holds the {advancing.stage} slot — only one goal can be past Plan at a time.
          </span>
        </div>
      )}

      {goals.length === 0 ? (
        <p className="muted">No goals yet. Click “+ New goal” to start one.</p>
      ) : (
        <ul className="goal-list">
          {goals.map((g) => {
            const isOpen = activeGoal?.slug === g.slug;
            const idx = STAGE_ORDER.indexOf(g.stage);
            const prev = idx > 0 ? STAGE_ORDER[idx - 1] : null;
            const next = idx < STAGE_ORDER.length - 1 ? STAGE_ORDER[idx + 1] : null;
            // Entering the advancing slot (Plan→Write) is blocked while another goal holds it.
            const slotTaken = g.stage === "Plan" && !!advancing && advancing.slug !== g.slug;
            const advanceDisabled = !next || slotTaken;
            return (
              <li key={g.slug} className={`goal-row ${isOpen ? "active" : ""} ${g.stage !== "Plan" ? "advancing" : ""}`}>
                <div className="goal-row-main">
                  <strong>{g.title}</strong>
                  <div className="goal-row-meta">
                    <span className={`stage-badge stage-${g.stage.toLowerCase()}`}>{g.stage}</span>
                    {isOpen ? " · ● open" : ""}
                    {` · ${g.subtaskCount} subtask${g.subtaskCount === 1 ? "" : "s"}`}
                    {when(g.createdAt) ? ` · ${when(g.createdAt)}` : ""}
                  </div>
                </div>
                <div className="goal-row-actions">
                  <div className="stage-controls">
                    <button
                      className="stage-btn"
                      onClick={() => onBackStage(g.slug)}
                      disabled={!prev}
                      title={prev ? `Back to ${prev}` : "Already at Plan"}
                    >
                      ◀
                    </button>
                    <button
                      className="stage-btn"
                      onClick={() => onAdvanceStage(g.slug)}
                      disabled={advanceDisabled}
                      title={
                        !next
                          ? "Already at Deploy"
                          : slotTaken
                            ? `${advancing!.title} is past Plan — move it back first`
                            : `Advance to ${next}`
                      }
                    >
                      {next ? `${next} ▶` : "▶"}
                    </button>
                  </div>
                  <button className="small-btn" onClick={() => (isOpen ? onResume() : onOpenGoal(g.slug))}>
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
