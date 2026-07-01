// Deterministic tests for Claude Conductor's on-disk structure + parsing logic.
// No LLM, no network. Run with:  npx tsx test/structure.test.ts   (from server/)
import assert from "node:assert/strict";
import { rm, mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { History, slugify } from "../src/history.js";
import { STAGES, nextStage, prevStage, isAdvancing } from "../src/stages.js";
import { Coordinator, firstUnusedSuggestion } from "../src/coordinator.js";

const TMP = path.join(process.cwd(), ".test-tmp");
let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log("PASS " + name);
  } catch (e) {
    console.log("FAIL " + name + " :: " + (e instanceof Error ? e.message : String(e)));
    process.exitCode = 1;
  }
}

async function main() {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  const h = new History(TMP);

  await test("slugify normalizes/caps/empty", () => {
    assert.equal(slugify("Hello World!"), "hello-world");
    assert.equal(slugify("  Mixed CASE  "), "mixed-case");
    assert.equal(slugify(""), "untitled");
    assert.equal(slugify("!!!"), "untitled");
    assert.ok(slugify("x".repeat(80)).length <= 50);
  });

  await test("history root is claude-conductor/goal-history", () => {
    assert.equal(h.base, path.join(TMP, "claude-conductor"));
    assert.equal(h.root, path.join(TMP, "claude-conductor", "goal-history"));
  });

  await test("ensure() creates the nested folder", async () => {
    await h.ensure();
    await access(h.root); // throws if missing
  });

  await test("path helpers point inside the goal folder", () => {
    assert.equal(h.goalDocPath("g"), path.join(h.root, "g", "g.md"));
    assert.equal(h.subtaskPath("g", "s"), path.join(h.root, "g", "s.md"));
    assert.equal(h.goalPlanPath("g"), path.join(h.root, "g", "g-plan.md"));
    assert.equal(h.subtaskPlanPath("g", "s"), path.join(h.root, "g", "plan", "s-plan.md"));
    assert.equal(h.suggestionsPath("g"), path.join(h.root, "g", "suggestions.json"));
  });

  await test("createGoal makes folder + meta; duplicate throws", async () => {
    const { slug } = await h.createGoal("My Goal", "2026-01-01T00:00:00Z");
    assert.equal(slug, "my-goal");
    assert.equal(await h.exists("my-goal"), true);
    const meta = await h.readMeta("my-goal");
    assert.equal(meta.title, "My Goal");
    await assert.rejects(() => h.createGoal("My Goal", "2026-01-02T00:00:00Z"));
  });

  await test("listGoals + saved subtasks + plans reflect files", async () => {
    const dir = h.goalDir("my-goal");
    await writeFile(h.goalDocPath("my-goal"), "# goal");
    await writeFile(h.subtaskPath("my-goal", "alpha"), "# alpha brief");
    await writeFile(h.subtaskPath("my-goal", "beta"), "# beta brief");
    await writeFile(h.goalPlanPath("my-goal"), "# goal plan");
    await mkdir(h.planDir("my-goal"), { recursive: true });
    await writeFile(h.subtaskPlanPath("my-goal", "alpha"), "# alpha plan");

    const goals = await h.listGoals();
    const g = goals.find((x) => x.slug === "my-goal");
    assert.ok(g, "goal listed");
    assert.equal(g!.title, "My Goal");
    assert.equal(g!.subtaskCount, 2, "two saved subtasks (alpha, beta)");

    const saved = await h.listSavedSubtasks("my-goal");
    assert.deepEqual(saved.map((s) => s.slug).sort(), ["alpha", "beta"]);

    const plans = await h.listPlans("my-goal");
    assert.equal(plans.goalPlan?.includes("goal plan"), true);
    assert.equal(plans.subtaskPlans.length, 1);
    assert.equal(plans.subtaskPlans[0].slug, "alpha");

    // goal doc + plan must NOT be counted as subtasks
    assert.ok(!saved.some((s) => s.slug === "my-goal"));
    assert.equal(dir, path.join(h.root, "my-goal"));
  });

  await test("readSuggestions defensive parsing", async () => {
    const cases: Array<[string, number]> = [
      ['[{"title":"A","description":"d"}]', 1],
      ["```json\n[{\"title\":\"B\",\"description\":\"d\"}]\n```", 1],
      ['prelude\n[{"title":"C"}]\npostlude', 1],
      ["not json", 0],
      ["[]", 0],
      ['[{"description":"no title"}]', 0],
      ['{"title":"obj not array"}', 0],
    ];
    for (const [content, expected] of cases) {
      await writeFile(h.suggestionsPath("my-goal"), content);
      const got = await h.readSuggestions("my-goal");
      assert.equal(got.length, expected, `suggestions for ${JSON.stringify(content).slice(0, 30)}`);
    }
    // missing file → []
    await rm(h.suggestionsPath("my-goal"), { force: true });
    assert.deepEqual(await h.readSuggestions("my-goal"), []);
  });

  await test("stage ordering helpers", () => {
    assert.deepEqual([...STAGES], ["Plan", "Write", "Test", "Deploy"]);
    assert.equal(nextStage("Plan"), "Write");
    assert.equal(nextStage("Deploy"), undefined);
    assert.equal(prevStage("Write"), "Plan");
    assert.equal(prevStage("Plan"), undefined);
    assert.equal(isAdvancing("Plan"), false);
    assert.equal(isAdvancing("Write"), true);
  });

  await test("meta carries stage; defaults to Plan; setStage persists + lists", async () => {
    const { slug } = await h.createGoal("Stage Goal", "2026-02-01T00:00:00Z");
    assert.equal((await h.readMeta(slug)).stage, "Plan");
    // legacy meta without a stage field → defaults to Plan
    await writeFile(h.metaPath(slug), JSON.stringify({ title: "Stage Goal", createdAt: "2026-02-01T00:00:00Z" }));
    assert.equal((await h.readMeta(slug)).stage, "Plan");
    await h.setStage(slug, "Write");
    assert.equal((await h.readMeta(slug)).stage, "Write");
    const g = (await h.listGoals()).find((x) => x.slug === slug);
    assert.equal(g!.stage, "Write");
  });

  await test("snapshotPlanForWrite freezes plan artifacts into write-input/", async () => {
    const { slug } = await h.createGoal("Snap Goal", "2026-03-01T00:00:00Z");
    await writeFile(h.goalDocPath(slug), "# doc");
    await writeFile(h.goalPlanPath(slug), "# plan");
    await writeFile(h.changesDocPath(slug), "# changes");
    await mkdir(h.planDir(slug), { recursive: true });
    await writeFile(h.subtaskPlanPath(slug, "alpha"), "# alpha plan");
    await h.snapshotPlanForWrite(slug, "2026-03-01T01:00:00Z");
    const dir = h.writeInputDir(slug);
    await access(path.join(dir, `${slug}.md`));
    await access(path.join(dir, `${slug}-plan.md`));
    await access(path.join(dir, `${slug}-changes.md`));
    await access(path.join(dir, "plan", "alpha-plan.md"));
    await access(path.join(dir, "snapshot.json"));
  });

  await test("history meta round-trips git branch (defaults to null)", async () => {
    const { slug } = await h.createGoal("Branchy Goal", "2026-04-01T00:00:00Z", "feature/x");
    assert.equal((await h.readMeta(slug)).branch, "feature/x");
    const g = (await h.listGoals()).find((x) => x.slug === slug);
    assert.equal(g!.branch, "feature/x");
    const { slug: s2 } = await h.createGoal("Branchless Goal", "2026-04-02T00:00:00Z");
    assert.equal((await h.readMeta(s2)).branch, null);
  });

  await test("coordinator: open/switch reports previous + parked subtasks", () => {
    const c = new Coordinator();
    assert.equal(c.getOpen(), null);
    assert.deepEqual(c.open("alpha"), { previous: null, parked: [] });
    c.registerSubtask("sess-1", "alpha", "auth-flow", "Auth Flow");
    const r = c.open("beta");
    assert.equal(r.previous, "alpha");
    assert.deepEqual(r.parked.map((p) => p.subtaskSlug), ["auth-flow"]);
    assert.equal(c.getOpen(), "beta");
    // The subtask stays attached to alpha even though beta is now open.
    assert.deepEqual(c.allSubtasks(), [{ goalSlug: "alpha", subtaskSlug: "auth-flow", title: "Auth Flow" }]);
  });

  await test("coordinator: subtask ownership, save→inbox, close, ack", () => {
    const c = new Coordinator();
    c.open("alpha");
    c.registerSubtask("sess-1", "alpha", "auth-flow", "Auth Flow");
    assert.equal(c.ownerOf("sess-1")?.subtaskSlug, "auth-flow");
    assert.equal(c.markSaved("missing"), undefined);
    assert.equal(c.markSaved("sess-1")?.subtaskSlug, "auth-flow");
    assert.deepEqual(c.inboxFor("alpha"), ["auth-flow"]);
    // close releases ownership but keeps it in the inbox until ack
    assert.equal(c.close("sess-1")?.subtaskSlug, "auth-flow");
    assert.equal(c.ownerOf("sess-1"), undefined);
    assert.deepEqual(c.inboxFor("alpha"), ["auth-flow"]);
    c.ackInbox("alpha", ["auth-flow"]);
    assert.deepEqual(c.inboxFor("alpha"), []);
  });

  await test("coordinator: clearOpen reports parked subtasks + nulls open goal", () => {
    const c = new Coordinator();
    assert.equal(c.clearOpen(), null); // nothing open
    c.open("alpha");
    c.registerSubtask("sess-1", "alpha", "auth-flow", "Auth Flow");
    const closed = c.clearOpen();
    assert.equal(closed?.slug, "alpha");
    assert.deepEqual(closed?.parked.map((p) => p.subtaskSlug), ["auth-flow"]);
    assert.equal(c.getOpen(), null);
  });

  await test("coordinator: request queue enqueue/claim/result", () => {
    const c = new Coordinator();
    const r = c.enqueue("subtask", { description: "x" }, "2026-05-01T00:00:00Z");
    assert.equal(r.status, "pending");
    assert.deepEqual(c.pendingRequests().map((x) => x.id), [r.id]);
    assert.equal(c.claimRequest(r.id)?.status, "running");
    assert.equal(c.claimRequest(r.id), undefined); // already claimed
    assert.deepEqual(c.pendingRequests(), []);
    c.setRequestResult(r.id, { result: "done text" });
    assert.equal(c.getRequest(r.id)?.status, "done");
    assert.equal(c.getRequest(r.id)?.result, "done text");
  });

  await test("coordinator: toState/loadState round-trips (incl. queue counter)", () => {
    const c = new Coordinator();
    c.open("alpha");
    c.registerSubtask("s1", "alpha", "auth-flow", "Auth Flow");
    c.markSaved("s1");
    c.enqueue("goal", { title: "Beta" }, "2026-05-02T00:00:00Z");
    const snap = JSON.parse(JSON.stringify(c.toState()));
    const c2 = new Coordinator();
    c2.loadState(snap);
    assert.equal(c2.getOpen(), "alpha");
    assert.equal(c2.ownerOf("s1")?.subtaskSlug, "auth-flow");
    assert.deepEqual(c2.inboxFor("alpha"), ["auth-flow"]);
    assert.equal(c2.pendingRequests().length, 1);
    assert.equal(c2.enqueue("subtask", {}, "2026-05-02T01:00:00Z").id, "req-2"); // counter preserved
  });

  await test("coordinator: onChange fires on mutation", () => {
    let n = 0;
    const c = new Coordinator(() => n++);
    c.open("alpha");
    c.enqueue("integrate", {}, "2026-05-03T00:00:00Z");
    assert.ok(n >= 2);
  });

  await test("coordinator: main session set on open, cleared on close, round-trips", () => {
    const c = new Coordinator();
    c.open("alpha", "main-sess");
    assert.equal(c.mainSession(), "main-sess");
    const c2 = new Coordinator();
    c2.loadState(JSON.parse(JSON.stringify(c.toState())));
    assert.equal(c2.mainSession(), "main-sess");
    c2.clearOpen();
    assert.equal(c2.mainSession(), null);
  });

  await test("coordinator: removeGoal purges ownership, inbox, and open state", () => {
    const c = new Coordinator();
    c.open("alpha", "main-sess");
    c.registerSubtask("s1", "alpha", "auth-flow", "Auth Flow");
    c.markSaved("s1");
    c.registerSubtask("s2", "beta", "other", "Other");
    c.removeGoal("alpha");
    assert.equal(c.getOpen(), null);
    assert.equal(c.mainSession(), null);
    assert.deepEqual(c.inboxFor("alpha"), []);
    assert.equal(c.ownerOf("s1"), undefined);
    assert.equal(c.ownerOf("s2")?.goalSlug, "beta"); // other goal untouched
  });

  await test("firstUnusedSuggestion skips taken slugs", () => {
    const suggs = [
      { title: "Auth Flow", description: "a" },
      { title: "Token Refresh", description: "b" },
    ];
    const taken = new Set(["auth-flow"]);
    const pick = firstUnusedSuggestion(suggs, taken, slugify);
    assert.equal(pick?.title, "Token Refresh");
    assert.equal(firstUnusedSuggestion(suggs, new Set(["auth-flow", "token-refresh"]), slugify), null);
  });

  await rm(TMP, { recursive: true, force: true });
  console.log(`\n${passed} test groups passed${process.exitCode ? " (with failures)" : ""}`);
}

main();
