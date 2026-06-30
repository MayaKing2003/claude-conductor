// The four code-development stages, in order. A goal advances one step at a time
// (Plan→Write→Test→Deploy) and can step back to the previous stage.
export const STAGES = ["Plan", "Write", "Test", "Deploy"] as const;

export type Stage = (typeof STAGES)[number];

export function nextStage(stage: Stage): Stage | undefined {
  const i = STAGES.indexOf(stage);
  return i >= 0 ? STAGES[i + 1] : undefined;
}

export function prevStage(stage: Stage): Stage | undefined {
  const i = STAGES.indexOf(stage);
  return i > 0 ? STAGES[i - 1] : undefined;
}

/** Anything past Plan occupies the single "advancing slot". */
export function isAdvancing(stage: Stage): boolean {
  return stage !== "Plan";
}
