import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { GoalMeta, GoalDetail, OpenSubtask } from "./types";

const POLL_MS = 2000;

interface Job {
  id: string;
  label: string;
}
interface JobResult {
  label: string;
  status: string;
  text: string;
}

export function App() {
  const [goals, setGoals] = useState<GoalMeta[]>([]);
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<GoalDetail | null>(null);
  const [openSubtasks, setOpenSubtasks] = useState<OpenSubtask[]>([]);
  const [connected, setConnected] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [jobResult, setJobResult] = useState<JobResult | null>(null);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;

  const refresh = useCallback(async () => {
    try {
      const g = await api.goals();
      setGoals(g.goals);
      setOpenSlug(g.openSlug);
      setConnected(true);
      // Default selection to the open goal.
      const sel = selectedRef.current ?? g.openSlug;
      if (sel !== selectedRef.current) setSelected(sel);
      if (sel) {
        const d = await api.goal(sel);
        setDetail(d.ok ? d : null);
      } else {
        setDetail(null);
      }
      const s = await api.subtasks();
      setOpenSubtasks(s.subtasks);
    } catch {
      setConnected(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);

  // Poll the active queued request until it finishes.
  useEffect(() => {
    if (!job) return;
    const t = setInterval(async () => {
      try {
        const r = await api.request(job.id);
        const req = r.request;
        if (req && (req.status === "done" || req.status === "error")) {
          setJobResult({ label: job.label, status: req.status, text: req.error ?? req.result ?? "" });
          setJob(null);
          void refresh();
        }
      } catch {
        /* keep polling */
      }
    }, 1000);
    return () => clearInterval(t);
  }, [job, refresh]);

  const enqueue = async (kind: "goal" | "subtask" | "integrate", args: Record<string, unknown>, label: string) => {
    const r = await api.enqueue(kind, args);
    if (r.ok && r.id) {
      setJobResult(null);
      setJob({ id: r.id, label });
    } else {
      setJobResult({ label, status: "error", text: r.error ?? "could not queue" });
    }
  };

  const newGoal = async () => {
    const desc = window.prompt("Describe the new goal:");
    if (desc && desc.trim()) await enqueue("goal", { description: desc.trim() }, "New goal & plan");
  };
  const planNext = () => enqueue("subtask", {}, "Plan next suggested subtask");
  const planSubtask = async () => {
    const desc = window.prompt("Describe the subtask:");
    if (desc && desc.trim()) await enqueue("subtask", { description: desc.trim() }, "Plan subtask");
  };
  const integrate = () => enqueue("integrate", {}, "Integrate pending subtasks");

  const stage = async (dir: "advance" | "back") => {
    await api.stage(dir);
    void refresh();
  };
  const reopen = async (g: GoalMeta) => {
    const r = await api.reopen(g.title);
    if (r.error) setJobResult({ label: "Open " + g.title, status: "error", text: r.error });
    setSelected(g.slug);
    void refresh();
  };
  const closeGoal = async () => {
    await api.closeGoal();
    void refresh();
  };

  const pendingCount = detail?.pending.length ?? 0;

  return (
    <div className="app">
      <header>
        <h1>🎼 Claude Conductor</h1>
        <span className={`conn ${connected ? "ok" : "bad"}`}>{connected ? "connected" : "offline"}</span>
        <span className="hint">queued commands run in a <code>/conductor-watch</code> terminal</span>
      </header>

      <div className="toolbar">
        <button onClick={newGoal} disabled={!!openSlug} title={openSlug ? "Close the open goal first" : "Create + plan a new goal"}>
          + New goal &amp; plan
        </button>
        <button onClick={planNext} disabled={!openSlug} title={openSlug ? "Plan the next suggested subtask" : "Open a goal first"}>
          Plan next suggested subtask
        </button>
        <button onClick={planSubtask} disabled={!openSlug}>
          Plan subtask…
        </button>
        <button onClick={integrate} disabled={!openSlug || pendingCount === 0}>
          Integrate pending{pendingCount ? ` (${pendingCount})` : ""}
        </button>
      </div>

      {job && (
        <div className="job thinking">
          <span className="spinner" /> Running <strong>{job.label}</strong>… waiting for a{" "}
          <code>/conductor-watch</code> terminal to pick it up.
        </div>
      )}
      {jobResult && (
        <div className={`job ${jobResult.status}`}>
          <button className="x" onClick={() => setJobResult(null)} title="dismiss">
            ✕
          </button>
          <strong>{jobResult.label}</strong> — {jobResult.status}
          {jobResult.text && <pre>{jobResult.text}</pre>}
        </div>
      )}

      <div className="columns">
        <section className="panel goal-list">
          <h2>Goals</h2>
          {goals.length === 0 && <p className="muted">No goals yet — “New goal &amp; plan”.</p>}
          <ul>
            {goals.map((g) => (
              <li key={g.slug} className={`${g.slug === selected ? "selected" : ""} ${g.open ? "open" : ""}`}>
                <button className="goal-pick" onClick={() => setSelected(g.slug)}>
                  <span className={`badge stage-${g.stage.toLowerCase()}`}>{g.stage}</span>
                  <span className="goal-title">{g.title}</span>
                  <span className="goal-meta">
                    {g.open ? "● open · " : ""}
                    {g.branch ? `⎇ ${g.branch} · ` : ""}
                    {g.subtaskCount} sub
                  </span>
                </button>
                {g.open ? (
                  <button className="mini" onClick={closeGoal}>
                    Close
                  </button>
                ) : (
                  <button className="mini" onClick={() => reopen(g)} disabled={!!openSlug} title={openSlug ? "Close the open goal first" : "Open this goal"}>
                    Open
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="panel goal-detail">
          {!detail ? (
            <p className="muted">Select a goal to view its plan.</p>
          ) : (
            <>
              <div className="detail-head">
                <h2>
                  {detail.title} <span className={`badge stage-${detail.stage.toLowerCase()}`}>{detail.stage}</span>
                </h2>
                {detail.open && (
                  <div className="stage-controls">
                    <button className="mini" onClick={() => stage("back")} disabled={detail.stage === "Plan"}>
                      ◀
                    </button>
                    <button className="mini" onClick={() => stage("advance")} disabled={detail.stage === "Deploy"}>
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
            </>
          )}
        </section>
      </div>

      <section className="panel open-subtasks">
        <h2>Open subtasks {openSubtasks.length ? `(${openSubtasks.length})` : ""}</h2>
        {openSubtasks.length === 0 ? (
          <p className="muted">None being planned right now.</p>
        ) : (
          <ul>
            {openSubtasks.map((s) => (
              <li key={s.goalSlug + "/" + s.subtaskSlug}>
                <code>{s.subtaskSlug}</code> → {s.goalSlug}
                {s.open ? " (open goal)" : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
