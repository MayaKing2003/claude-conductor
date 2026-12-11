import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activeLeases,
  checkWrite,
  createGoal,
  createTask,
  type Db,
  delegateTask,
  openDb,
  releaseLeases,
  setTaskLifecycle,
  shQuote,
  startSession,
  typeLine,
  unleasedConflicts,
  wakeOnStop,
  wakeWaiting,
  writeTarget,
  writeWaits,
} from "../src/core";
import { handleHook } from "../src/hooks";
import { readJsonLines, runTam, tempRepo } from "./helpers";

describe("write leases", () => {
  let db: Db;
  let parent: number;
  const kids: number[] = [];
  beforeEach(() => {
    db = openDb(":memory:");
    const goalId = createGoal(db, { title: "g" }).id;
    parent = createTask(db, { goalId, title: "Parent" }).id;
    kids.length = 0;
    for (const name of ["a", "b", "c"]) {
      const id = createTask(db, { goalId, title: `Child ${name}`, parentTaskId: parent }).id;
      db.prepare("UPDATE tasks SET worktree_path = ?, branch = ? WHERE id = ?").run(
        `/wt/${name}`,
        `tandem/${id}-${name}`,
        id,
      );
      kids.push(id);
    }
  });
  afterEach(() => db.close());
  const a = () => kids[0] as number;
  const b = () => kids[1] as number;
  const c = () => kids[2] as number;

  it("finds the file a write tool targets, relative to the checkout", () => {
    expect(writeTarget("Edit", { file_path: "/wt/a/src/x.ts" }, "/wt/a")).toBe("src/x.ts");
    expect(writeTarget("Write", { file_path: "src/y.ts" }, "/wt/a")).toBe("src/y.ts");
    expect(writeTarget("NotebookEdit", { notebook_path: "/wt/a/n.ipynb" }, "/wt/a")).toBe(
      "n.ipynb",
    );
    expect(writeTarget("Read", { file_path: "/wt/a/x" }, "/wt/a")).toBeUndefined();
    expect(writeTarget("Edit", { file_path: "/etc/hosts" }, "/wt/a")).toBeUndefined();
    expect(
      writeTarget("Edit", { file_path: "/wt/a/.tam/runs/2/debug.md" }, "/wt/a"),
    ).toBeUndefined();
  });

  it("gives a file to subtasks one at a time, in the order they asked", () => {
    expect(checkWrite(db, a(), "src/x.ts")).toEqual({ allow: true });
    expect(checkWrite(db, a(), "src/x.ts")).toEqual({ allow: true }); // already holds it
    const denyB = checkWrite(db, b(), "src/x.ts");
    expect(denyB.allow).toBe(false);
    if (!denyB.allow) {
      expect(denyB.reason).toContain(`#${a()} ("Child a") is changing src/x.ts`);
      expect(denyB.label).toBe(`waiting for src/x.ts (#${a()})`);
    }
    const denyC = checkWrite(db, c(), "src/x.ts");
    expect(!denyC.allow && denyC.reason).toContain("2 tasks are ahead of you");
    expect(checkWrite(db, b(), "src/other.ts")).toEqual({ allow: true }); // other files are free

    releaseLeases(db, a());
    expect(checkWrite(db, c(), "src/x.ts").allow).toBe(false); // b asked first
    expect(checkWrite(db, b(), "src/x.ts")).toEqual({ allow: true });
    releaseLeases(db, b());
    expect(checkWrite(db, c(), "src/x.ts")).toEqual({ allow: true });
  });

  it("lets subtasks change different chunks of one file at once, one per chunk", () => {
    expect(checkWrite(db, a(), "src/x.ts", "decl:foo")).toEqual({ allow: true });
    expect(checkWrite(db, b(), "src/x.ts", "decl:bar")).toEqual({ allow: true });
    const d = checkWrite(db, c(), "src/x.ts", "decl:foo");
    expect(d.allow).toBe(false);
    if (!d.allow) {
      expect(d.label).toBe(`waiting for foo in src/x.ts (#${a()})`);
      expect(d.reason).toContain("other functions in this file are fine");
    }
    expect(checkWrite(db, c(), "src/x.ts", "imports")).toEqual({ allow: true });
    // the whole file waits for every chunk, and chunks asked for later wait behind it
    expect(checkWrite(db, a(), "src/y.ts", "decl:q")).toEqual({ allow: true });
    expect(checkWrite(db, b(), "src/y.ts", "*").allow).toBe(false);
    expect(checkWrite(db, c(), "src/y.ts", "decl:r").allow).toBe(false); // b asked first
    releaseLeases(db, a());
    expect(checkWrite(db, c(), "src/y.ts", "decl:r").allow).toBe(false);
    expect(checkWrite(db, b(), "src/y.ts", "*")).toEqual({ allow: true });
    expect(checkWrite(db, b(), "src/y.ts", "decl:z")).toEqual({ allow: true }); // covered by *
    releaseLeases(db, b());
    expect(checkWrite(db, c(), "src/y.ts", "decl:r")).toEqual({ allow: true });
  });

  it("never lets two subtasks wait on each other forever", () => {
    // each holds a function and then wants the whole file: the older request goes first
    checkWrite(db, a(), "src/x.ts", "decl:foo");
    checkWrite(db, b(), "src/x.ts", "decl:bar");
    expect(checkWrite(db, a(), "src/x.ts", "*").allow).toBe(false); // b holds bar
    expect(checkWrite(db, b(), "src/x.ts", "*").allow).toBe(false); // a asked first
    expect(checkWrite(db, a(), "src/x.ts", "*")).toEqual({ allow: true });

    // an earlier request that waits for something we hold doesn't hold us up
    checkWrite(db, a(), "src/w.ts", "decl:foo");
    expect(checkWrite(db, b(), "src/w.ts", "*").allow).toBe(false);
    expect(checkWrite(db, a(), "src/w.ts", "decl:bar")).toEqual({ allow: true });
  });

  it("breaks a deadlock across files: the oldest request in the loop goes first, woken at once", () => {
    expect(checkWrite(db, a(), "f1").allow).toBe(true);
    expect(checkWrite(db, b(), "f2").allow).toBe(true);
    expect(checkWrite(db, a(), "f2").allow).toBe(false); // b holds f2; no loop yet
    expect(writeWaits(db).get(a())).toBe(`waiting for f2 (#${b()})`);
    // b's request closes the loop; a asked first, so a goes, and is told without retrying
    expect(checkWrite(db, b(), "f1").allow).toBe(false);
    expect(writeWaits(db).has(a())).toBe(false); // woken (no live agent here: wait just ends)
    expect(writeWaits(db).has(b())).toBe(true);
    expect(checkWrite(db, a(), "f2")).toEqual({ allow: true });
    expect(checkWrite(db, b(), "f1").allow).toBe(false); // still waits for a to land
  });

  it("breaks a deadlock of three subtasks over chunks of one file", () => {
    checkWrite(db, a(), "x.ts", "decl:p");
    checkWrite(db, b(), "x.ts", "decl:q");
    checkWrite(db, c(), "x.ts", "decl:r");
    expect(checkWrite(db, a(), "x.ts", "decl:q").allow).toBe(false);
    expect(checkWrite(db, b(), "x.ts", "decl:r").allow).toBe(false);
    expect(checkWrite(db, c(), "x.ts", "decl:p").allow).toBe(false); // closes the loop
    expect(writeWaits(db).has(a())).toBe(false); // a's request is the oldest: woken
    expect(checkWrite(db, a(), "x.ts", "decl:q")).toEqual({ allow: true });
    expect(checkWrite(db, b(), "x.ts", "decl:r").allow).toBe(false);
    expect(checkWrite(db, c(), "x.ts", "decl:p").allow).toBe(false);
  });

  it("treats a joined chunk as all of its parts", () => {
    expect(checkWrite(db, a(), "x.ts", "decl:p,decl:q").allow).toBe(true);
    const d = checkWrite(db, b(), "x.ts", "decl:q");
    expect(!d.allow && d.label).toBe(`waiting for q in x.ts (#${a()})`);
    expect(!d.allow && d.reason).toContain("is changing p and q in x.ts");
    expect(checkWrite(db, b(), "x.ts", "decl:r").allow).toBe(true);
    expect(checkWrite(db, a(), "x.ts", "decl:p")).toEqual({ allow: true }); // covered
    expect(activeLeases(db, { taskId: a() })).toHaveLength(1);
  });

  it("closing or finishing a subtask frees its files and wakes whoever waited", () => {
    checkWrite(db, a(), "src/x.ts");
    checkWrite(db, b(), "src/x.ts");
    expect(writeWaits(db).has(b())).toBe(true);
    setTaskLifecycle(db, a(), "closed");
    expect(writeWaits(db).has(b())).toBe(false);
  });

  it("says what happened when it wakes a task", () => {
    checkWrite(db, a(), "src/x.ts");
    checkWrite(db, parent, "src/p.ts");
    const freed = releaseLeases(db, a()); // released without landing (unlock, failed handoff)
    expect(freed.freed).toEqual(["src/x.ts"]);
    const text = freed.woke.find((w) => w.taskId === parent)?.text;
    expect(text).toContain("can write again");
    expect(text).not.toContain("merged into your checkout");
    checkWrite(db, b(), "src/x.ts");
    checkWrite(db, parent, "src/p.ts");
    const landed = releaseLeases(db, b(), "landed").woke.find((w) => w.taskId === parent);
    expect(landed?.text).toContain("merged into your checkout");
  });

  it("drops a ready marker once the task gets its write by itself", () => {
    checkWrite(db, a(), "src/x.ts");
    db.prepare("INSERT INTO write_waits (task_id, label) VALUES (?, 'ready:')").run(b());
    expect(checkWrite(db, b(), "src/y.ts")).toEqual({ allow: true });
    expect(wakeOnStop(db, b())).toBeUndefined();
  });

  it("pauses the parent's writes while a subtask holds or waits for a file", () => {
    expect(checkWrite(db, parent, "src/p.ts")).toEqual({ allow: true });
    checkWrite(db, a(), "src/x.ts");
    const d = checkWrite(db, parent, "src/p.ts");
    expect(d.allow).toBe(false);
    if (!d.allow) {
      expect(d.reason).toContain("Your writes are paused");
      expect(d.label).toBe(`writes paused until #${a()} lands`);
    }
    expect(writeWaits(db).get(parent)).toBe(`writes paused until #${a()} lands`);
    expect(activeLeases(db, { taskId: parent })).toEqual([]); // parents take no leases
    setTaskLifecycle(db, a(), "closed"); // closing releases
    expect(checkWrite(db, parent, "src/p.ts")).toEqual({ allow: true });
  });

  it("wakes waiting tasks once they can write; busy agents hear it when their turn ends", () => {
    checkWrite(db, a(), "src/x.ts");
    checkWrite(db, parent, "src/p.ts");
    expect(wakeWaiting(db)).toEqual([]); // still blocked
    expect(wakeOnStop(db, parent)).toBeUndefined();
    // no live agent pane here: nothing to type into, so the wait just ends
    expect(releaseLeases(db, a(), "landed").woke).toMatchObject([
      { taskId: parent, reason: "landed", merged: undefined, how: "none" },
    ]);
    expect(writeWaits(db).size).toBe(0);
    // an agent that was busy at release time is told by its Stop hook, once
    db.prepare("INSERT INTO write_waits (task_id, label) VALUES (?, 'ready:')").run(parent);
    expect(wakeOnStop(db, parent)).toContain("you can write again");
    expect(wakeOnStop(db, parent)).toBeUndefined();
  });

  it("the PreToolUse hook finds the chunk in the file the agent is editing", () => {
    const dir = mkdtempSync(join(tmpdir(), "tandem-chunk-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(
        join(dir, "src/x.ts"),
        "export function foo() {\n  return 1;\n}\n\nexport function bar() {\n  return 2;\n}\n",
      );
      const sb = startSession(db, { taskId: b(), cwd: dir });
      checkWrite(db, a(), "src/x.ts", "decl:foo");
      const edit = (old: string) =>
        handleHook(db, sb.id, "PreToolUse", {
          tool_name: "Edit",
          tool_input: { file_path: join(dir, "src/x.ts"), old_string: old, new_string: "x" },
        });
      expect(edit("return 2;")).toBeUndefined();
      expect(activeLeases(db, { taskId: b() }).map((l) => l.chunk)).toEqual(["decl:bar"]);
      expect(edit("return 1;")?.hookSpecificOutput?.permissionDecision).toBe("deny");
      // text that isn't in the file: the edit fails by itself, so it takes no lease
      checkWrite(db, c(), "src/x.ts", "*");
      expect(edit("not in the file")).toBeUndefined();
      expect(activeLeases(db, { taskId: b() }).map((l) => l.chunk)).toEqual([
        "decl:bar",
        "decl:foo",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the PreToolUse hook denies with a reason the agent reads", () => {
    const sb = startSession(db, { taskId: b(), cwd: "/wt/b" });
    checkWrite(db, a(), "src/x.ts");
    const out = handleHook(db, sb.id, "PreToolUse", {
      tool_name: "Edit",
      tool_input: { file_path: "/wt/b/src/x.ts", old_string: "a", new_string: "b" },
    });
    expect(out?.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(out?.hookSpecificOutput?.permissionDecisionReason).toContain("is changing src/x.ts");
    expect(
      handleHook(db, sb.id, "PreToolUse", {
        tool_name: "Read",
        tool_input: { file_path: "/wt/b/src/x.ts" },
      }),
    ).toBeUndefined();
  });

  it("flags files a subtask changed without a lease that another holds", () => {
    checkWrite(db, a(), "src/x.ts");
    checkWrite(db, b(), "src/y.ts");
    expect(unleasedConflicts(db, b(), ["src/x.ts", "src/y.ts", "src/z.ts"])).toEqual(["src/x.ts"]);
  });
});

// ---- end to end: two subtasks want the same file while the parent works ----

const SCRIPTED = join(import.meta.dirname, "fixtures", "scripted-agent.mjs");

async function waitFor<T>(fn: () => T | undefined | false, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe("safe parallel writes (end to end)", () => {
  let repo: ReturnType<typeof tempRepo>;
  let socket: string;
  let saved: NodeJS.ProcessEnv;
  let log: string;
  beforeEach(() => {
    saved = { ...process.env };
    repo = tempRepo();
    socket = `tam-test-${process.pid}-${Date.now()}`;
    log = join(repo.root, "agents.jsonl");
    Object.assign(process.env, {
      TAM_TMUX_SOCKET: socket,
      TAM_AUTO_LAND: "1",
      TAM_AGENT_CMD: `FAKE_LOG=${shQuote(log)} ${shQuote(process.execPath)} ${shQuote(SCRIPTED)}`,
    });
    runTam(repo.dir, ["goal", "add", "g"]);
    runTam(repo.dir, ["task", "add", "Parent"]);
  });
  afterEach(() => {
    process.env = saved;
    try {
      execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" });
    } catch {}
    repo.cleanup();
  });

  const events = () => readJsonLines(log);

  it("subtasks take turns on a shared file, land in order, and the parent waits for both", async () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    const db = openDb(dbPath);
    try {
      runTam(repo.dir, ["open", "1", "--background"]);
      const parentSession = await waitFor(
        () =>
          db
            .prepare("SELECT tmux_pane FROM sessions WHERE task_id = 1 AND status = 'idle'")
            .get() as { tmux_pane: string } | undefined,
      );
      const delegate = (title: string, work: string) =>
        delegateTask(db, {
          parentTaskId: 1,
          title,
          instructions: `DO: ${work}`,
          parentCwd: repo.dir,
          dbPath,
        }).childTaskId;
      const a2 = delegate("Child A", "EDIT shared.txt from-a; WAIT 6000; HANDOFF");
      await waitFor(() => activeLeases(db, { path: "shared.txt" }).length === 1);
      const b2 = delegate("Child B", "EDIT shared.txt from-b; HANDOFF");
      await waitFor(() => events().some((e) => e.task === b2 && e.denied === "shared.txt"));

      typeLine(parentSession.tmux_pane, "DO: EDIT parent.txt from-parent");
      await waitFor(() => events().some((e) => e.task === 1 && e.denied === "parent.txt"));

      // A lands, B gets A's change and its turn, lands; then the parent may write
      // the agent logs an edit after committing it, so wait for the log, not the file
      await waitFor(() => events().some((e) => e.task === 1 && e.edited === "parent.txt"), 90_000);
      expect(readFileSync(join(repo.dir, "shared.txt"), "utf8")).toBe("from-a\nfrom-b\n");
      expect(readFileSync(join(repo.dir, "parent.txt"), "utf8")).toBe("from-parent\n");
      expect(activeLeases(db)).toEqual([]);
      expect(
        [a2, b2].map(
          (id) =>
            (
              db.prepare("SELECT lifecycle FROM tasks WHERE id = ?").get(id) as {
                lifecycle: string;
              }
            ).lifecycle,
        ),
      ).toEqual(["closed", "closed"]);
      const order = events()
        .filter((e) => e.edited)
        .map((e) => `${e.task}:${e.edited}`);
      expect(order).toEqual([`${a2}:shared.txt`, `${b2}:shared.txt`, "1:parent.txt"]);
    } catch (err) {
      const hooksLog = join(repo.dir, ".git", "tam", "hooks.log");
      console.log(
        JSON.stringify(
          {
            events: events(),
            hooks: existsSync(hooksLog) ? readFileSync(hooksLog, "utf8") : "",
            sessions: db.prepare("SELECT task_id, status, exit_reason FROM sessions").all(),
            leases: db.prepare("SELECT * FROM leases").all(),
            waits: db.prepare("SELECT * FROM write_waits").all(),
            handoffs: db.prepare("SELECT child_task_id, outcome FROM handoffs").all(),
            tasks: db.prepare("SELECT id, lifecycle FROM tasks").all(),
          },
          null,
          1,
        ),
      );
      throw err;
    } finally {
      db.close();
    }
  }, 150_000);

  it("subtasks edit different functions of one file at once; the same function waits", async () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    writeFileSync(
      join(repo.dir, "app.ts"),
      'function foo() {\n  const tag = "foo"\n  return tag.trim()\n}\n\nfunction bar() {\n  return "bar"\n}\n',
    );
    execFileSync("git", ["add", "app.ts"], { cwd: repo.dir });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "app"], {
      cwd: repo.dir,
    });
    const db = openDb(dbPath);
    try {
      const delegate = (title: string, work: string) =>
        delegateTask(db, {
          parentTaskId: 1,
          title,
          instructions: `DO: ${work}`,
          parentCwd: repo.dir,
          dbPath,
        }).childTaskId;
      const a2 = delegate("Child A", 'REPLACE app.ts "foo" "foo-a"; WAIT 6000; HANDOFF');
      await waitFor(() => events().some((e) => e.task === a2 && e.edited));
      const b2 = delegate("Child B", 'REPLACE app.ts "bar" "bar-b"; HANDOFF');
      const c2 = delegate("Child C", 'REPLACE app.ts tag.trim() tag.trim()+"-c"; HANDOFF');
      await waitFor(() => events().some((e) => e.task === c2 && e.denied === "app.ts"));
      // B edited bar while A still held foo
      await waitFor(() => events().some((e) => e.task === b2 && e.edited));
      expect(events().some((e) => e.task === a2 && e.handoff)).toBe(false);
      expect(events().find((e) => e.task === c2 && e.denied)?.reason).toContain("foo in app.ts");

      await waitFor(
        () =>
          (
            db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE lifecycle = 'closed'").get() as {
              n: number;
            }
          ).n === 3,
        90_000,
      );
      expect(readFileSync(join(repo.dir, "app.ts"), "utf8")).toBe(
        'function foo() {\n  const tag = "foo-a"\n  return tag.trim()+"-c"\n}\n\nfunction bar() {\n  return "bar-b"\n}\n',
      );
      expect(activeLeases(db)).toEqual([]);
      expect(events().filter((e) => e.missing)).toEqual([]);
    } catch (err) {
      console.log(
        JSON.stringify(
          {
            events: events(),
            leases: db.prepare("SELECT * FROM leases").all(),
            waits: db.prepare("SELECT * FROM write_waits").all(),
            tasks: db.prepare("SELECT id, lifecycle FROM tasks").all(),
          },
          null,
          1,
        ),
      );
      throw err;
    } finally {
      db.close();
    }
  }, 150_000);

  it("a landing that conflicts goes back to the subtask, which merges and hands back again", async () => {
    const dbPath = join(repo.dir, ".git", "tam", "tam.db");
    writeFileSync(join(repo.dir, "app.ts"), 'function foo() {\n  return "foo"\n}\n');
    execFileSync("git", ["add", "app.ts"], { cwd: repo.dir });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "app"], {
      cwd: repo.dir,
    });
    const db = openDb(dbPath);
    try {
      const delegate = (title: string, work: string) =>
        delegateTask(db, {
          parentTaskId: 1,
          title,
          instructions: `DO: ${work}`,
          parentCwd: repo.dir,
          dbPath,
        }).childTaskId;
      // B changes the same line without a lease (as a shell command would), and hands back
      // after A has landed
      const b2 = delegate("Child B", 'RAW app.ts "foo" "foo-b"; WAIT 8000; HANDOFF');
      await waitFor(() => events().some((e) => e.task === b2 && e.edited));
      const a2 = delegate("Child A", 'REPLACE app.ts "foo" "foo-a"; HANDOFF');
      await waitFor(
        () =>
          (
            db.prepare("SELECT lifecycle FROM tasks WHERE id = ?").get(a2) as {
              lifecycle: string;
            }
          ).lifecycle === "closed",
      );
      expect(events().some((e) => e.task === b2 && e.handoff)).toBe(false);
      await waitFor(() => events().some((e) => e.task === b2 && e.resolved), 90_000);
      await waitFor(
        () =>
          (
            db.prepare("SELECT lifecycle FROM tasks WHERE id = ?").get(b2) as {
              lifecycle: string;
            }
          ).lifecycle === "closed",
        60_000,
      );
      expect(readFileSync(join(repo.dir, "app.ts"), "utf8")).toBe(
        'function foo() {\n  return "foo-b"\n}\n',
      );
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM handoffs WHERE child_task_id = ?").get(b2),
      ).toEqual({ n: 2 });
    } catch (err) {
      console.log(
        JSON.stringify(
          {
            events: events(),
            tasks: db.prepare("SELECT id, lifecycle FROM tasks").all(),
            pings: db.prepare("SELECT * FROM pings").all(),
          },
          null,
          1,
        ),
      );
      throw err;
    } finally {
      db.close();
    }
  }, 150_000);
});
