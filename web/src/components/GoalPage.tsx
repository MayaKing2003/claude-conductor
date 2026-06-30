import { useState } from "react";
import type { SavedSubtask, GoalPlans, Suggestion, Stage } from "../protocol.js";
import type { UiSubtask, ActivityEntry } from "../App.js";
import { ParentPanel } from "./ParentPanel.js";
import { RunningSubtasks } from "./RunningSubtasks.js";
import { NewSubtaskModal } from "./NewSubtaskModal.js";

const STAGE_ORDER: Stage[] = ["Plan", "Write", "Test", "Deploy"];

interface Props {
  title: string;
  stage: Stage;
  scope: { repoRoot: string; scopeDir: string } | null;
  goalDoc: string | null;
  changesDoc: string | null;
  status: string;
  parentLog: string;
  parentIdle: boolean;
  subtasks: UiSubtask[];
  savedSubtasks: SavedSubtask[];
  plans: GoalPlans;
  suggestions: Suggestion[];
  activity: Record<string, ActivityEntry>;
  now: number;
  ready: boolean;
  onBackHome: () => void;
  onCloseGoal: () => void;
  onAdvanceStage: () => void;
  onBackStage: () => void;
  onParentSend: (text: string) => void;
  onClearParent: () => void;
  onNewSubtask: (title: string, description: string) => void;
  onCloseSubtask: (id: string) => void;
  onIngestSubtask: (id: string) => void;
  onSuggestChanges: () => void;
  onSuggestChangesInScope: () => void;
  onReopenSubtask: (slug: string) => void;
  onDeleteSubtask: (slug: string) => void;
  onSubtaskMessage: (id: string, text: string) => void;
  onCancelCommand: (id: string) => void;
  onSaveGoalPlan: () => void;
  onEditGoalPlan: (instruction: string) => void;
  onSaveSubtaskPlan: (id: string) => void;
  onAcceptSuggestion: (s: Suggestion) => void;
  onRejectSuggestion: (s: Suggestion) => void;
}

export function GoalPage(p: Props) {
  const [modalOpen, setModalOpen] = useState(false);

  const planSlugs = new Set(p.plans.subtaskPlans.map((x) => x.slug));
  const stageIdx = STAGE_ORDER.indexOf(p.stage);
  const prevStageLabel = stageIdx > 0 ? STAGE_ORDER[stageIdx - 1] : null;
  const nextStageLabel = stageIdx < STAGE_ORDER.length - 1 ? STAGE_ORDER[stageIdx + 1] : null;

  return (
    <div className="goal-page">
      <div className="goal-bar">
        <button className="ghost small-btn" onClick={p.onBackHome}>
          ← Home
        </button>
        <h2 className="goal-bar-title">🎯 {p.title}</h2>
        <span className={`stage-badge stage-${p.stage.toLowerCase()}`}>{p.stage}</span>
        <div className="stage-controls">
          <button
            className="stage-btn"
            onClick={p.onBackStage}
            disabled={STAGE_ORDER.indexOf(p.stage) === 0}
            title={prevStageLabel ? `Back to ${prevStageLabel}` : "Already at Plan"}
          >
            ◀
          </button>
          <button
            className="stage-btn"
            onClick={p.onAdvanceStage}
            disabled={!nextStageLabel}
            title={nextStageLabel ? `Advance to ${nextStageLabel}` : "Already at Deploy"}
          >
            {nextStageLabel ? `${nextStageLabel} ▶` : "▶"}
          </button>
        </div>
        <button className="close small-btn" onClick={p.onCloseGoal}>
          Close goal
        </button>
      </div>

      {p.scope && (
        <p className="scope-banner" title="The planner explores the whole repo (read-only); proposed code changes are scoped to this folder.">
          <span className="scope-label">Scope</span>
          <code>{p.scope.scopeDir === "." ? "repo root" : p.scope.scopeDir}</code>
          <span className="scope-sep">·</span>
          exploring <code>{p.scope.repoRoot}</code> <span className="scope-ro">(read-only)</span>
        </p>
      )}

      {p.status && <p className="status">{p.status}</p>}
      {p.goalDoc && (
        <details className="goal-doc" open>
          <summary>Goal doc &amp; draft plan</summary>
          <pre>{p.goalDoc}</pre>
        </details>
      )}
      {p.changesDoc && (
        <details className="goal-doc changes-doc" open>
          <summary>Suggested code changes</summary>
          <pre>{p.changesDoc}</pre>
        </details>
      )}

      <div className="columns">
        <ParentPanel
          goal={p.title}
          log={p.parentLog}
          idle={p.parentIdle}
          goalPlanSaved={!!p.plans.goalPlan}
          activity={p.activity["parent"]}
          now={p.now}
          onSend={p.onParentSend}
          onClear={p.onClearParent}
          onSaveGoalPlan={p.onSaveGoalPlan}
          onEditGoalPlan={p.onEditGoalPlan}
          onSuggestChanges={p.onSuggestChanges}
          onSuggestChangesInScope={p.onSuggestChangesInScope}
          scopeDir={p.scope?.scopeDir ?? null}
          onCancelCommand={p.onCancelCommand}
        />
        <RunningSubtasks
          subtasks={p.subtasks}
          savedSubtasks={p.savedSubtasks}
          planSlugs={planSlugs}
          suggestions={p.suggestions}
          activity={p.activity}
          now={p.now}
          ready={p.ready}
          onNew={() => setModalOpen(true)}
          onClose={p.onCloseSubtask}
          onIngest={p.onIngestSubtask}
          onReopen={p.onReopenSubtask}
          onDelete={p.onDeleteSubtask}
          onSavePlan={p.onSaveSubtaskPlan}
          onMessage={p.onSubtaskMessage}
          onCancel={p.onCancelCommand}
          onAcceptSuggestion={p.onAcceptSuggestion}
          onRejectSuggestion={p.onRejectSuggestion}
        />
      </div>

      {modalOpen && (
        <NewSubtaskModal
          onCancel={() => setModalOpen(false)}
          onCreate={(title, description) => {
            p.onNewSubtask(title, description);
            setModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
