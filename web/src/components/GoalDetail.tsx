import type { GoalDetail as GoalDetailData } from "../types";

interface Props {
  detail: GoalDetailData | null;
  onStage: (dir: "advance" | "back") => void;
}

export function GoalDetail({ detail, onStage }: Props) {
  if (!detail) {
    return (
      <section className="panel goal-detail">
        <p className="muted">Select a goal to view its plan.</p>
      </section>
    );
  }
  return (
    <section className="panel goal-detail">
      <div className="detail-head">
        <h2>
          {detail.title} <span className={`badge stage-${detail.stage.toLowerCase()}`}>{detail.stage}</span>
        </h2>
        {detail.open && (
          <div className="stage-controls">
            <button className="mini" onClick={() => onStage("back")} disabled={detail.stage === "Plan"}>
              ◀
            </button>
            <button className="mini" onClick={() => onStage("advance")} disabled={detail.stage === "Deploy"}>
              ▶
            </button>
          </div>
        )}
      </div>
      {detail.branch && <p className="muted small">branch: {detail.branch}</p>}
      {detail.pending.length > 0 && (
        <p className="pending">
          {detail.pending.length} subtask(s) awaiting integration{detail.open ? " — use “Integrate pending”." : "."}
        </p>
      )}
      <h3>Plan</h3>
      <pre className="doc">{detail.doc || "(no plan written yet)"}</pre>
      {detail.subtasks.length > 0 && (
        <>
          <h3>Subtasks</h3>
          {detail.subtasks.map((s) => (
            <details key={s.slug} className="subtask">
              <summary>{s.title}</summary>
              <pre className="doc">{s.content || "(empty)"}</pre>
            </details>
          ))}
        </>
      )}
    </section>
  );
}
