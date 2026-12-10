import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A second process waking the same task while the first one types: simulated by a tmux
// that wakes again from inside the first send-keys.
const typed: string[] = [];
let reenter: (() => void) | undefined;
vi.mock("../src/core/tmux", async (orig) => ({
  ...(await orig<typeof import("../src/core/tmux")>()),
  livePaneIds: () => new Set(["%9"]),
  tmux: (...args: string[]) => {
    if (args[0] !== "send-keys" || args.at(-1) === "Enter") return "";
    typed.push(args.join(" "));
    const again = reenter;
    reenter = undefined;
    again?.();
    return "";
  },
}));

const core = await import("../src/core");

describe("waking a waiting agent", () => {
  let db: InstanceType<typeof import("better-sqlite3")>;
  let parent: number;
  let child: number;
  beforeEach(() => {
    typed.length = 0;
    db = core.openDb(":memory:") as typeof db;
    const goalId = core.createGoal(db, { title: "g" }).id;
    parent = core.createTask(db, { goalId, title: "Parent" }).id;
    child = core.createTask(db, { goalId, title: "Child", parentTaskId: parent }).id;
    db.prepare("UPDATE tasks SET worktree_path = '/wt/c', branch = 'b' WHERE id = ?").run(child);
    const s = core.startSession(db, { taskId: parent, cwd: "/repo" });
    db.prepare("UPDATE sessions SET tmux_pane = '%9', status = 'idle' WHERE id = ?").run(s.id);
  });
  afterEach(() => db.close());

  it("types the wake-up line once even when two wakers race", () => {
    core.checkWrite(db, child, "src/x.ts");
    core.checkWrite(db, parent, "src/p.ts"); // paused
    db.prepare(
      `UPDATE leases SET released_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE task_id = ?`,
    ).run(child);
    let inner: unknown[] = [];
    reenter = () => {
      inner = core.wakeWaiting(db);
    };
    const outer = core.wakeWaiting(db);
    expect(typed).toHaveLength(1);
    expect([...outer, ...inner].map((w) => (w as { taskId: number }).taskId)).toEqual([parent]);
    expect(core.writeWaits(db).size).toBe(0);
  });
});
