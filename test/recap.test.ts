import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildRecap,
  createGoal,
  createTask,
  type Db,
  endSession,
  openDb,
  openRepoDb,
  saveCheckpoint,
  startSession,
  submitHandoff,
} from "../src/core";
import { tamJson, tempRepo } from "./helpers";

describe("buildRecap", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it("merges every checkpoint, lists subtasks, and ends with what's still open", () => {
    const g = createGoal(db, { title: "Calculator" }).id;
    const t = createTask(db, { goalId: g, title: "Add mul/div" });
    const done = createTask(db, { goalId: g, title: "Tests", parentTaskId: t.id });
    createTask(db, { goalId: g, title: "Docs", parentTaskId: t.id });
    const s = startSession(db, { taskId: t.id, cwd: "/r" });
    saveCheckpoint(db, {
      taskId: t.id,
      completed: ["added mul", "added div"],
      decisions: ["throw on divide by zero"],
      verification: [{ command: "node -e …", result: "failed" }],
      nextSteps: ["fix rounding"],
    });
    saveCheckpoint(db, {
      taskId: t.id,
      completed: ["added div", "fixed rounding"],
      verification: [{ command: "node --test", result: "passed", note: "8 tests" }],
      blockers: ["need a decision on BigInt"],
      nextSteps: ["write README", "open PR"],
      git: { branch: "main", commit: "abcdef1234", dirty: false },
    });
    endSession(db, s.id, null);
    submitHandoff(db, {
      childTaskId: done.id,
      outcome: "completed",
      summary: "8 tests, all pass",
      git: { branch: "tandem/2-tests", commit: "1234567890" },
    });

    const md = buildRecap(db, t.id);
    expect(md.split("\n").slice(0, 3)).toEqual([
      "## Add mul/div (#1)",
      "",
      expect.stringMatching(
        /^Goal: Calculator · open · 1 session, \S+ of agent time · `main` @ abcdef1$/,
      ),
    ]);
    expect(md).toContain("### Done\n- added mul\n- added div\n- fixed rounding\n");
    expect(md).toContain("### Decisions\n- throw on divide by zero");
    // verification is from the latest checkpoint only
    expect(md).toContain("### Verification\n- `node --test`: passed (8 tests)\n");
    expect(md).not.toContain("node -e");
    expect(md).toContain(
      "### Subtasks\n- #2 Tests — **completed** (`tandem/2-tests` @ 1234567): 8 tests, all pass\n- #3 Docs — no agent, hasn't reported back yet",
    );
    expect(md).toContain("### Blockers\n- need a decision on BigInt");
    expect(md.endsWith("### Next steps\n1. write README\n2. open PR")).toBe(true);
  });

  it("includes the summary's requests, work in progress and failed approaches", () => {
    const g = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId: g, title: "parser" });
    saveCheckpoint(db, {
      taskId: t.id,
      requests: ['"tabs" (replaces earlier: "2 spaces")'],
      current: "rewriting parse()",
      tried: ["regex parser: too slow"],
    });
    const md = buildRecap(db, t.id);
    expect(md).toContain('### Requests\n- "tabs" (replaces earlier: "2 spaces")');
    expect(md).toContain("**In progress:** rewriting parse()");
    expect(md).toContain("### Tried and failed\n- regex parser: too slow");
  });

  it("says so when there's nothing saved yet", () => {
    const g = createGoal(db, { title: "g" }).id;
    const t = createTask(db, { goalId: g, title: "fresh" });
    const md = buildRecap(db, t.id);
    expect(md).toContain("Goal: g · open · no sessions yet");
    expect(md).toContain("_No checkpoints saved yet._");
    expect(md).not.toContain("###");
  });
});

describe("tandem recap", () => {
  it("prints markdown, or {markdown} with --json", () => {
    const repo = tempRepo();
    try {
      const db = openRepoDb(repo.dir);
      const g = createGoal(db, { title: "g" }).id;
      createTask(db, { goalId: g, title: "x" });
      db.close();
      const { code, data } = tamJson(repo.dir, ["recap", "1"]);
      expect(code).toBe(0);
      expect(data.markdown.startsWith("## x (#1)")).toBe(true);
    } finally {
      repo.cleanup();
    }
  });
});
