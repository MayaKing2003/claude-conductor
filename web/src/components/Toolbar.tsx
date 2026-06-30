interface Props {
  openSlug: string | null;
  pendingCount: number;
  onNewGoal: () => void;
  onPlanNext: () => void;
  onPlanSubtask: () => void;
  onIntegrate: () => void;
}

export function Toolbar({ openSlug, pendingCount, onNewGoal, onPlanNext, onPlanSubtask, onIntegrate }: Props) {
  return (
    <div className="toolbar">
      <button onClick={onNewGoal} disabled={!!openSlug} title={openSlug ? "Close the open goal first" : "Create + plan a new goal"}>
        + New goal &amp; plan
      </button>
      <button onClick={onPlanNext} disabled={!openSlug} title={openSlug ? "Plan the next suggested subtask" : "Open a goal first"}>
        Plan next suggested subtask
      </button>
      <button onClick={onPlanSubtask} disabled={!openSlug}>
        Plan subtask…
      </button>
      <button onClick={onIntegrate} disabled={!openSlug || pendingCount === 0}>
        Integrate pending{pendingCount ? ` (${pendingCount})` : ""}
      </button>
    </div>
  );
}
