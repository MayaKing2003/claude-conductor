import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { GoalMeta, GoalDetail as GoalDetailData, OpenSubtask, Job, JobResult } from "./types";
import { GoalList } from "./components/GoalList";
import { GoalDetail } from "./components/GoalDetail";
import { Subtasks } from "./components/Subtasks";
import { Toolbar } from "./components/Toolbar";
import { JobBanner } from "./components/JobBanner";

const POLL_MS = 2000;

export function App() {
  const [goals, setGoals] = useState<GoalMeta[]>([]);
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<GoalDetailData | null>(null);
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
      const sel = selectedRef.current ?? g.openSlug; // default selection to the open goal
      if (sel !== selectedRef.current) setSelected(sel);
      setDetail(sel ? await api.goal(sel).then((d) => (d.ok ? d : null)) : null);
      setOpenSubtasks((await api.subtasks()).subtasks);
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
        const req = (await api.request(job.id)).request;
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
  const planSubtask = async () => {
    const desc = window.prompt("Describe the subtask:");
    if (desc && desc.trim()) await enqueue("subtask", { arg: desc.trim() }, "Plan subtask");
  };

  // Titles already planned (saved or open) for the selected goal — to mark suggestions done.
  const plannedTitles = new Set<string>([
    ...(detail?.subtasks ?? []).map((s) => s.title.toLowerCase()),
    ...openSubtasks.filter((o) => detail && o.goalSlug === detail.slug).map((o) => o.title.toLowerCase()),
  ]);

  const stage = async (dir: "advance" | "back") => {
    await api.stage(dir);
    void refresh();
  };
  const open = async (g: GoalMeta) => {
    const r = await api.reopen(g.title);
    if (r.error) setJobResult({ label: "Open " + g.title, status: "error", text: r.error });
    setSelected(g.slug);
    void refresh();
  };
  const closeGoal = async () => {
    await api.closeGoal();
    void refresh();
  };

  return (
    <div className="app">
      <header>
        <h1>🎼 Claude Conductor</h1>
        <span className={`conn ${connected ? "ok" : "bad"}`}>{connected ? "connected" : "offline"}</span>
        <span className="hint">
          queued commands run in a <code>/conductor-watch</code> terminal
        </span>
      </header>

      <Toolbar
        openSlug={openSlug}
        pendingCount={detail?.pending.length ?? 0}
        onNewGoal={newGoal}
        onIntegrate={() => enqueue("integrate", {}, "Integrate pending subtasks")}
      />

      <JobBanner job={job} jobResult={jobResult} onDismiss={() => setJobResult(null)} />

      <div className="columns">
        <GoalList goals={goals} selected={selected} openSlug={openSlug} onSelect={setSelected} onOpen={open} onClose={closeGoal} />
        <GoalDetail detail={detail} onStage={stage} />
      </div>

      <Subtasks
        suggestions={detail?.suggestions ?? []}
        plannedTitles={plannedTitles}
        openSubtasks={openSubtasks}
        onPlanSuggestion={(title) => enqueue("subtask", { arg: title }, "Plan: " + title)}
        onPlanSubtask={planSubtask}
      />
    </div>
  );
}
