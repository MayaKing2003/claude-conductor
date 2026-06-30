import { useEffect, useRef, useState } from "react";
import type { ActivityEntry } from "../App.js";
import { ActivityBadge } from "./ActivityBadge.js";

interface Props {
  goal: string;
  log: string;
  idle: boolean;
  goalPlanSaved: boolean;
  activity?: ActivityEntry;
  now: number;
  onSend: (text: string) => void;
  onClear: () => void;
  onSaveGoalPlan: () => void;
  onEditGoalPlan: (instruction: string) => void;
  onSuggestChanges: () => void;
  onSuggestChangesInScope: () => void;
  scopeDir: string | null;
  onCancelCommand: (id: string) => void;
}

export function ParentPanel({
  goal,
  log,
  idle,
  goalPlanSaved,
  activity,
  now,
  onSend,
  onClear,
  onSaveGoalPlan,
  onEditGoalPlan,
  onSuggestChanges,
  onSuggestChangesInScope,
  scopeDir,
  onCancelCommand,
}: Props) {
  const [draft, setDraft] = useState("");
  const [planEdit, setPlanEdit] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [log]);

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  };

  return (
    <section className="panel parent">
      <div className="parent-head">
        <h2>Conductor {idle ? "" : "· thinking…"}</h2>
        <ActivityBadge activity={activity} now={now} onCancel={onCancelCommand} />
        <div className="parent-head-actions">
          <button className="ghost small-btn" onClick={onSaveGoalPlan} disabled={!idle}>
            {goalPlanSaved ? "✓ Goal plan saved" : "Save goal plan"}
          </button>
          <button
            className="ghost small-btn"
            onClick={onSuggestChanges}
            disabled={!idle}
            title="Have the conductor write concrete suggested code changes (in-scope + out-of-scope) from everything it's learned"
          >
            Suggest code changes
          </button>
          <button
            className="ghost small-btn"
            onClick={onSuggestChangesInScope}
            disabled={!idle}
            title={`Re-plan the changes so they stay within ${scopeDir && scopeDir !== "." ? scopeDir : "the scope folder"}; anything needing edits elsewhere is listed as a blocker`}
          >
            Try again — in-scope only
          </button>
          <button className="ghost small-btn" onClick={onClear} disabled={!log}>
            Clear
          </button>
        </div>
      </div>
      <div className="goal-chip">🎯 {goal}</div>
      <div className="parent-log">
        <pre>{log || "Researching…"}</pre>
        <div ref={endRef} />
      </div>
      <div className="chat">
        <input
          value={draft}
          placeholder="Message the conductor (refine the goal, ask what it found…)"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
        <button onClick={submit} disabled={!draft.trim()}>
          Send
        </button>
      </div>

      {goalPlanSaved && (
        <div className="chat plan-edit">
          <input
            value={planEdit}
            placeholder="Update the goal plan… (tell the conductor what to change)"
            disabled={!idle}
            onChange={(e) => setPlanEdit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && planEdit.trim() && idle) {
                onEditGoalPlan(planEdit.trim());
                setPlanEdit("");
              }
            }}
          />
          <button
            onClick={() => {
              onEditGoalPlan(planEdit.trim());
              setPlanEdit("");
            }}
            disabled={!planEdit.trim() || !idle}
          >
            Update plan
          </button>
        </div>
      )}
    </section>
  );
}
