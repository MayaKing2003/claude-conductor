interface Props {
  openSlug: string | null;
  pendingCount: number;
  onNewGoal: () => void;
  onIntegrate: () => void;
}

export function Toolbar({ openSlug, pendingCount, onNewGoal, onIntegrate }: Props) {
  return (
    <div className="toolbar">
      <button onClick={onNewGoal} disabled={!!openSlug} title={openSlug ? "Close the open goal first" : "Create + plan a new goal"}>
        + New goal &amp; plan
      </button>
      <button onClick={onIntegrate} disabled={!openSlug || pendingCount === 0}>
        Integrate pending{pendingCount ? ` (${pendingCount})` : ""}
      </button>
    </div>
  );
}
