// `tandem demo`: builds a sample project ("recipe-box") at four save points, so a demo can
// jump between a barely started, a half-finished and a finished project without waiting
// for agents. Everything is made through tam's own core functions; only the clock is
// faked, so history reads like hours of work instead of the few seconds the build takes.
//
//   1-just-started   a goal and four tasks, no agents yet (⏎ starts a real one)
//   2-halfway        needs you · working · ready to land · checks fail · waiting in a chain
//   3-finished       everything landed and verified; history, recap and `tandem why` to show
//   4-all-skills     3, plus one task taken through plan → write → test → deploy by a flow
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeRun,
  addDependency,
  advanceRun,
  checkWrite,
  createGoal,
  createTask,
  createWorktree,
  type Db,
  endSession,
  finishStep,
  flowKickoff,
  getTask,
  gitState,
  hasSession,
  landTask,
  launchSession,
  markViewed,
  noteStepPrompt,
  openDb,
  queueFlow,
  recordSessionStatus,
  recordStep,
  resolveDbPath,
  saveCheckpoint,
  setTaskLifecycle,
  shQuote,
  startSession,
  submitHandoff,
  TamError,
  tmux,
  verifyTask,
  workspaceName,
} from "../core";

export const STAGES = ["1-just-started", "2-halfway", "3-finished", "4-all-skills"] as const;
export type Stage = 1 | 2 | 3 | 4;
const MARKER = ".tam-demo";
const STAND_IN = join(dirname(fileURLToPath(import.meta.url)), "stand-in.mjs");

export interface DemoOptions {
  /** Folder that holds the projects (default ~/tandem-demo). */
  dir?: string;
  /** Build only these stages (default all four). */
  stages?: Stage[];
  /** Skip the scripted agent panes in 2-halfway (tests, or no tmux). */
  agents?: boolean;
}

export interface DemoProject {
  stage: Stage;
  path: string;
  workspace: string;
}

export const defaultDemoDir = () => join(homedir(), "tandem-demo");

export function buildDemo(opts: DemoOptions = {}): DemoProject[] {
  // resolved, like git's paths, so the workspace name matches the one `tandem` picks there
  mkdirSync(opts.dir ?? defaultDemoDir(), { recursive: true });
  const base = realpathSync(opts.dir ?? defaultDemoDir());
  const stages = opts.stages ?? [1, 2, 3, 4];
  delete process.env.TAM_DB; // run from inside an agent pane, this would point at its repo
  return stages.map((stage) => {
    const path = join(base, STAGES[stage - 1] as string);
    resetDir(path);
    const project = new Project(path, stage);
    try {
      project.build(opts.agents ?? true);
    } finally {
      project.close();
    }
    return { stage, path, workspace: workspaceName(path) };
  });
}

/** Remove a previous build (and its tmux workspace). Refuses to touch anything else. */
function resetDir(path: string): void {
  if (existsSync(path)) {
    if (!existsSync(join(path, MARKER))) {
      throw new TamError(
        "CONFLICT",
        `${path} exists and wasn't made by tandem demo`,
        "move it aside or pass --dir <empty folder>",
      );
    }
    const ws = workspaceName(path);
    try {
      if (hasSession(ws)) tmux("kill-session", "-t", `=${ws}`);
    } catch {
      // no tmux: nothing to clean up
    }
    rmSync(path, { recursive: true, force: true });
  }
  mkdirSync(path, { recursive: true });
}

/** Minutes of (fake) project time before "now" at which each stage's story begins. */
const STORY_START: Record<Stage, number> = { 1: 12, 2: 185, 3: 330, 4: 420 };

class Project {
  readonly db: Db;
  readonly dbPath: string;
  private readonly start: number;

  constructor(
    readonly root: string,
    readonly stage: Stage,
  ) {
    this.start = Date.now() - STORY_START[stage] * 60_000;
    writeFileSync(join(root, MARKER), "made by `tandem demo`; rebuilt (deleted) on the next run\n");
    this.git("init", "--quiet", "--initial-branch=main");
    this.git("config", "user.name", "tandem demo");
    this.git("config", "user.email", "demo@example.invalid");
    this.git("config", "commit.gpgsign", "false");
    this.dbPath = resolveDbPath(root);
    this.db = openDb(this.dbPath);
  }

  close() {
    this.db.close();
    delete process.env.GIT_AUTHOR_DATE;
    delete process.env.GIT_COMMITTER_DATE;
  }

  git(...args: string[]): string {
    return this.gitIn(this.root, ...args);
  }

  gitIn(cwd: string, ...args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  }

  write(cwd: string, files: Record<string, string>) {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
  }

  commit(cwd: string, message: string, files: Record<string, string>) {
    this.write(cwd, files);
    this.gitIn(cwd, "add", "-A", "--", ...Object.keys(files));
    this.gitIn(cwd, "commit", "--quiet", "-m", message);
    return this.gitIn(cwd, "rev-parse", "HEAD");
  }

  /**
   * Run `fn` as if at `minute` minutes into the story: rows it writes (and git commits it
   * makes) get that time. Steps must come in story order.
   */
  at<T>(minute: number, fn: () => T): T {
    const fake = new Date(this.start + minute * 60_000).toISOString();
    process.env.GIT_AUTHOR_DATE = fake;
    process.env.GIT_COMMITTER_DATE = fake;
    const real = new Date(Date.now() - 1).toISOString();
    const out = fn();
    retime(this.db, real, fake);
    return out;
  }

  session(
    taskId: number,
    cwd: string,
    from: number,
    to: number | null,
    opts: { status?: "working" | "idle"; rolledOver?: boolean } = {},
  ) {
    const s = this.at(from, () => {
      const s = startSession(this.db, { taskId, cwd });
      recordSessionStatus(this.db, s.id, opts.status ?? "working");
      return s;
    });
    if (to !== null) {
      this.at(to, () => {
        endSession(this.db, s.id, opts.rolledOver ? "rolled over" : "process exited");
        if (opts.rolledOver) {
          // its context filled: it wrote a summary and a fresh session took over
          this.db
            .prepare("UPDATE sessions SET rollover = 'done', context_pct = 76 WHERE id = ?")
            .run(s.id);
        }
      });
    }
    return s.id;
  }

  checkpoint(taskId: number, cwd: string, sessionId: string | undefined, c: Checkpoint) {
    const g = gitState(cwd);
    return saveCheckpoint(this.db, {
      taskId,
      sessionId,
      requests: c.requests ?? [],
      current: c.current,
      completed: c.completed ?? [],
      decisions: c.decisions ?? [],
      tried: c.tried ?? [],
      files: c.files ?? [],
      verification: (c.ran ?? []).map((command) => ({ command, result: "passed" as const })),
      blockers: c.blockers ?? [],
      nextSteps: c.next ?? [],
      notes: c.notes,
      git: { branch: g.branch, commit: g.commit, dirty: g.dirty },
    });
  }

  /** A scripted agent pane, so the sidebar shows a live agent in `status`. */
  liveAgent(
    taskId: number,
    title: string,
    scene: "waiting" | "working" | "idle",
    from: number,
    since: number,
    script: { lines?: string[]; spin?: string } = {},
  ) {
    const extra = [
      script.lines ? `DEMO_LINES=${shQuote(JSON.stringify(script.lines))}` : "",
      script.spin ? `DEMO_SPIN=${shQuote(script.spin)}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const cmd = `DEMO_SCENE=${scene} DEMO_TASK=${shQuote(`#${taskId} ${title}`)} ${extra} ${shQuote(process.execPath)} ${shQuote(STAND_IN)}`;
    const { session } = this.at(from, () =>
      launchSession(this.db, taskId, { root: this.root, dbPath: this.dbPath, agentCommand: cmd }),
    );
    this.at(since, () => recordSessionStatus(this.db, session.id, scene));
    return session.id;
  }

  /**
   * Halfway only: a flow partway through (plan done, write running), two subtasks taking
   * turns on one function, and a test step that found the export bug.
   */
  halfwayExtras(goal: number, search: number, exportT: number, agents: boolean) {
    const { db, root } = this;
    // a flow: plan ✓ write ● test · deploy ·
    const importT = this.at(
      112,
      () =>
        createTask(db, {
          goalId: goal,
          title: "Import recipes from a URL",
          instructions: "`recipe import <url>` reads a JSON recipe and saves it.",
        }).id,
    );
    const wtI = this.at(113, () => createWorktree(db, importT, { parentCwd: root }).path);
    const sI = agents
      ? this.liveAgent(importT, "Import recipes from a URL", "working", 114, 160, {
          lines: [
            "⏺ /tandem:plan → plans/import.md (finish_step: done)",
            '⏺ [tandem] Flow "default", step 2 of 4: use the Tandem skill "write"',
            "⏺ Read plans/import.md",
            "⏺ Write src/import.js +31",
          ],
          spin: "Writing the import command…",
        })
      : this.session(importT, wtI, 114, null);
    this.at(115, () => {
      const run = queueFlow(db, importT, {
        skills: ["plan", "write", "test", "deploy"],
        input: "import recipes from a URL",
      });
      flowKickoff(db, getTask(db, importT), "");
      noteStepPrompt(db, importT, sI, "/tandem:plan mode=auto import recipes from a URL");
      return run;
    });
    this.at(128, () => {
      this.commit(wtI, "Plan: import recipes from a URL", FILES.importPlan);
      finishStep(db, {
        taskId: importT,
        sessionId: sI,
        summary: "Plan in plans/import.md: fetch, validate, save; 3 test cases.",
        outcome: "done",
        output: "plans/import.md",
      });
      const run = activeRun(db, importT);
      if (run) advanceRun(db, run, wtI, "stop"); // write starts
    });
    db.prepare("UPDATE sessions SET context_pct = 22 WHERE id = ?").run(sI);

    // two subtasks of #3 want the same function: one changes it, the other waits its turn
    const plural = this.at(
      140,
      () =>
        createTask(db, {
          goalId: goal,
          title: "Match plural ingredients (eggs → egg)",
          parentTaskId: search,
        }).id,
    );
    const rank = this.at(
      141,
      () =>
        createTask(db, {
          goalId: goal,
          title: "Rank results by matching ingredients",
          parentTaskId: search,
        }).id,
    );
    for (const [id, minute] of [
      [plural, 142],
      [rank, 143],
    ] as const) {
      this.at(minute, () => createWorktree(db, id, { parentCwd: root }));
    }
    this.at(150, () => checkWrite(db, plural, "src/search.js", "decl:searchRecipes"));
    const denied = this.at(152, () => checkWrite(db, rank, "src/search.js", "decl:searchRecipes"));
    if (agents) {
      this.liveAgent(plural, "Match plural ingredients (eggs → egg)", "working", 144, 150, {
        lines: ["⏺ Read src/search.js", "⏺ Edit src/search.js (searchRecipes) +6 −2"],
        spin: "Normalizing plurals…",
      });
      this.liveAgent(rank, "Rank results by matching ingredients", "idle", 145, 152, {
        lines: [
          "⏺ Read src/search.js",
          "⏺ Edit src/search.js (searchRecipes)",
          `  ⎿ ${denied.allow ? "" : denied.reason}`,
          "⏺ The function is taken; I've finished what I can and I'm ending my turn.",
        ],
      });
    }

    // the test skill caught the export bug
    const sT = this.session(exportT, root, 162, 166);
    this.at(163, () => {
      recordStep(db, {
        taskId: exportT,
        sessionId: sT,
        skill: "test",
        input: "",
        mode: "step",
        status: "running",
      });
      finishStep(db, {
        taskId: exportT,
        sessionId: sT,
        summary: "2 of 7 tests fail: the heading is missing the recipe name.",
        outcome: "blocked",
      });
    });
  }

  build(agents: boolean) {
    const { db, root } = this;
    // ---- 1: just started -------------------------------------------------------------
    const goal = this.at(0, () => {
      this.commit(root, "Start recipe-box", FILES.start);
      return createGoal(db, { title: "Ship recipe-box v1" }).id;
    });
    const t = this.at(2, () => ({
      store: createTask(db, {
        goalId: goal,
        title: "Store recipes in a JSON file",
        instructions: "Keep it dependency-free. Tests with node:test.",
      }).id,
      cli: createTask(db, {
        goalId: goal,
        title: "Add `add` and `list` commands",
        instructions: "`recipe add <name> --ingredients a,b` and `recipe list [--tag t]`.",
      }).id,
      search: createTask(db, {
        goalId: goal,
        title: "Search recipes by ingredient",
        instructions: "`recipe search egg flour` lists recipes that use all of them.",
      }).id,
      readme: createTask(db, { goalId: goal, title: "Document usage in the README" }).id,
    }));
    if (this.stage === 1) return;

    // ---- 2: halfway ------------------------------------------------------------------
    const launch = this.at(4, () => createGoal(db, { title: "Launch" }).id);
    const exportT = this.at(5, () => {
      addDependency(db, t.readme, t.search); // README waits for search to finish
      return createTask(db, {
        goalId: goal,
        title: "Export a recipe to Markdown",
        instructions: "`recipe export <name>` prints Markdown: title, ingredients, steps.",
      }).id;
    });
    const notes = this.at(
      6,
      () => createTask(db, { goalId: launch, title: "Write release notes" }).id,
    );

    // #1 storage: done and verified
    const s1 = this.session(t.store, root, 10, 52);
    this.at(30, () => this.commit(root, "Store recipes in data/recipes.json", FILES.store));
    this.at(48, () =>
      this.checkpoint(t.store, root, s1, {
        completed: ["loadRecipes / saveRecipe in src/store.js", "tests for save + reload"],
        decisions: [
          "JSON file over SQLite: zero dependencies, and the data is tiny",
          "store under data/ so one folder holds everything a user might back up",
        ],
        ran: ["node --test"],
        next: [],
      }),
    );
    this.at(50, () => verifyTask(db, t.store, { cwd: root }));
    this.at(53, () => setTaskLifecycle(db, t.store, "closed"));

    // #6 export: works in its own worktree; its checkpoint claims tests pass, they don't
    const wt6 = this.at(56, () => createWorktree(db, exportT, { parentCwd: root }).path);
    const s6 = this.session(exportT, wt6, 57, 96);
    this.at(80, () => this.commit(wt6, "Export a recipe as Markdown", FILES.exportBroken));
    this.at(94, () =>
      this.checkpoint(exportT, wt6, s6, {
        completed: ["src/export.js renders a recipe as Markdown"],
        decisions: ["ingredients as a bulleted list, steps numbered"],
        ran: ["node --test"],
        next: ["add `recipe export` to the CLI"],
      }),
    );

    // #3 search: the agent writes search.js, then hands its tests to a subtask
    const s3 = this.session(t.search, root, 60, 100, { rolledOver: true });
    this.at(75, () => this.commit(root, "Search recipes by ingredient", FILES.search));
    this.at(90, () =>
      this.checkpoint(t.search, root, s3, {
        requests: [
          '"recipe search egg flour lists recipes that use all of them"',
          '"ignore case" (added later)',
          '"match whole words" (replaces earlier: "match any substring")',
        ],
        current: "search works; next is ranking results, after the tests subtask lands",
        completed: ["searchRecipes(recipes, terms) in src/search.js"],
        decisions: ["a recipe matches only if it has every term (AND, not OR)"],
        tried: ["a regex per term: slow and wrong on 'egg' vs 'eggplant'; split into words"],
        files: ["src/search.js", "src/cli.js"],
        ran: ["node --test"],
        next: ["rank results by how many ingredients match"],
      }),
    );
    const test4 = this.at(
      95,
      () =>
        createTask(db, {
          goalId: goal,
          title: "Write search tests",
          parentTaskId: t.search,
          instructions: "Cover: one term, several terms, no match, case-insensitive.",
        }).id,
    );
    const wt4 = this.at(96, () => createWorktree(db, test4, { parentCwd: root }).path);

    // You looked at everything here; what happens after this is "news".
    this.at(105, () => {
      for (const id of [t.store, t.cli, t.search, t.readme, exportT, notes, test4]) {
        markViewed(db, id);
      }
    });

    const s4 = this.session(test4, wt4, 110, 160);
    this.at(140, () => this.commit(wt4, "Tests for ingredient search", FILES.searchTests));
    const cp4 = this.at(155, () =>
      this.checkpoint(test4, wt4, s4, {
        completed: ["5 tests in test/search.test.js, all passing"],
        decisions: ["test the pure function, not the CLI, so tests need no temp files"],
        ran: ["node --test"],
      }),
    );
    this.at(158, () =>
      submitHandoff(db, {
        childTaskId: test4,
        outcome: "completed",
        summary: "Added 5 search tests (one term, several, none, case, empty). All pass.",
        checkpointId: cp4.id,
        git: { branch: gitState(wt4).branch, commit: gitState(wt4).commit },
      }),
    );
    this.at(165, () => verifyTask(db, exportT, { cwd: root })); // ✗ checks fail

    // #2 CLI: in progress, waiting on a permission prompt
    this.at(150, () => this.commit(root, "WIP: add and list commands", FILES.cliWip));
    if (this.stage === 2) {
      this.halfwayExtras(goal, t.search, exportT, agents);
      if (agents) {
        const cli = this.liveAgent(t.cli, "Add `add` and `list` commands", "waiting", 130, 178);
        const search = this.liveAgent(
          t.search,
          "Search recipes by ingredient",
          "working",
          168,
          168,
        );
        // context use, as the status line reports it: #2 is close to rolling over
        this.db.prepare("UPDATE sessions SET context_pct = ? WHERE id = ?").run(71, cli);
        this.db.prepare("UPDATE sessions SET context_pct = ? WHERE id = ?").run(34, search);
      }
      this.at(170, () =>
        this.checkpoint(t.cli, root, undefined, {
          completed: ["`add` parses --ingredients and --tags"],
          next: ["wire `list --tag`", "print a friendly message when there are no recipes"],
        }),
      );
      return;
    }

    // ---- 3: finished -----------------------------------------------------------------
    const s2 = this.session(t.cli, root, 170, 215);
    this.at(205, () => this.commit(root, "add and list commands", FILES.cli));
    this.at(212, () =>
      this.checkpoint(t.cli, root, s2, {
        completed: ["`recipe add` and `recipe list [--tag t]`"],
        decisions: ["tags are free text, stored lowercase so `--tag Dinner` finds `dinner`"],
        ran: ["node --test"],
      }),
    );
    this.at(214, () => verifyTask(db, t.cli, { cwd: root }));
    this.at(216, () => setTaskLifecycle(db, t.cli, "closed"));

    this.at(220, () => landTask(db, test4, { cwd: root, dbPath: this.dbPath }));
    const s3b = this.session(t.search, root, 222, 240);
    this.at(236, () => {
      this.commit(root, "Rank search results by matching ingredients", FILES.searchRanked);
      this.checkpoint(t.search, root, s3b, {
        completed: ["results ranked by matching ingredients", "landed #7's tests"],
        decisions: ["ties keep insertion order so results are stable"],
        ran: ["node --test"],
      });
    });
    this.at(238, () => verifyTask(db, t.search, { cwd: root }));
    this.at(241, () => {
      setTaskLifecycle(db, t.search, "closed");
      // the chain fired: README started by itself when search finished
      db.prepare("UPDATE task_deps SET fired_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
    });
    const s5 = this.session(t.readme, root, 242, 270);
    this.at(265, () => {
      this.commit(root, "Document usage", FILES.readme);
      this.checkpoint(t.readme, root, s5, {
        completed: ["README: install, add, list, search, export"],
        decisions: ["examples use real output, copied from a run"],
      });
    });
    this.at(271, () => setTaskLifecycle(db, t.readme, "closed"));

    const s6b = this.session(exportT, wt6, 250, 290);
    this.at(280, () => {
      this.commit(wt6, "Export: put the recipe name in the heading", FILES.exportFixed);
      this.checkpoint(exportT, wt6, s6b, {
        completed: [
          "fixed the missing heading Tandem's re-run caught",
          "`recipe export` in the CLI",
        ],
        decisions: ["re-ran the tests instead of trusting the old checkpoint"],
        ran: ["node --test"],
      });
    });
    this.at(286, () => verifyTask(db, exportT, { cwd: root }));
    this.at(292, () => {
      this.git("merge", "--no-ff", "--quiet", "-m", "Merge export", gitState(wt6).branch ?? "");
      setTaskLifecycle(db, exportT, "closed");
    });

    const s7 = this.session(notes, root, 295, 318);
    this.at(315, () => {
      this.commit(root, "Release notes for v1", FILES.notes);
      this.checkpoint(notes, root, s7, {
        completed: ["CHANGELOG.md for v1.0.0"],
        decisions: ["keep a changelog by hand; five features don't need tooling"],
      });
    });
    this.at(320, () => setTaskLifecycle(db, notes, "closed"));
    if (this.stage === 4) this.allSkills(goal);
  }

  /**
   * 4 only: one task run through the default flow, every step reporting back with its
   * output: the plan file, the code, the tests, then this repo's own deploy steps.
   */
  allSkills(goal: number) {
    const { db, root } = this;
    this.at(321, () => {
      this.commit(root, "Deploy steps for this repo", FILES.deployDoc);
      this.git("init", "--quiet", "--bare", ".git/demo-origin.git");
      this.git("remote", "add", "origin", join(root, ".git", "demo-origin.git"));
      this.git("push", "--quiet", "origin", "main");
    });
    const task = this.at(
      322,
      () =>
        createTask(db, {
          goalId: goal,
          title: "Import recipes from a URL",
          instructions: "`recipe import <url>` reads a JSON recipe and saves it.",
        }).id,
    );
    const wt = this.at(323, () => createWorktree(db, task, { parentCwd: root }).path);
    const sid = this.session(task, wt, 324, 395);
    const request = "import recipes from a URL";
    this.at(324, () =>
      queueFlow(db, task, { skills: ["plan", "write", "test", "deploy"], input: request }),
    );
    this.at(325, () => {
      flowKickoff(db, getTask(db, task), "");
      noteStepPrompt(db, task, sid, `/tandem:plan mode=auto ${request}`);
    });
    const step = (minute: number, summary: string, output?: string) =>
      this.at(minute, () => {
        finishStep(db, { taskId: task, sessionId: sid, summary, outcome: "done", output });
        const run = activeRun(db, task);
        if (run) advanceRun(db, run, wt, "stop");
      });

    this.at(336, () => this.commit(wt, "Plan: import recipes from a URL", FILES.importPlan));
    step(337, "Plan in plans/import.md: fetch, validate, save; 3 test cases.", "plans/import.md");

    this.at(352, () => this.commit(wt, "Import a recipe from a URL", FILES.importCode));
    this.at(358, () => this.commit(wt, "recipe import in the CLI", cliWithImport()));
    step(
      359,
      "Built as planned: importRecipe in src/import.js and `recipe import <url>`. One change: fetch is a parameter, so tests need no network.",
    );

    this.at(370, () => this.commit(wt, "Tests for import", FILES.importTests));
    this.at(372, () =>
      this.checkpoint(task, wt, sid, {
        completed: ["importRecipe + `recipe import`", "3 import tests, all passing"],
        decisions: ["fetch is passed in, so tests use a fake and never touch the network"],
        files: ["src/import.js", "src/cli.js", "test/import.test.js"],
        ran: ["node --test"],
      }),
    );
    this.at(373, () => verifyTask(db, task, { cwd: wt }));
    step(
      374,
      "Fixed 1 of 1: an HTTP error said 'undefined' instead of the URL. All 13 tests pass.",
    );

    const branch = gitState(wt).branch ?? "";
    this.at(388, () => {
      this.git("merge", "--no-ff", "--quiet", "-m", `Merge ${branch}`, branch);
      this.git("tag", "v1.1.0");
      this.git("push", "--quiet", "origin", "main", "v1.1.0");
    });
    step(
      390,
      `Followed .tandem/deploy.md: merged ${branch} into main, tagged v1.1.0, pushed both.`,
    );
    this.at(396, () => setTaskLifecycle(db, task, "closed"));
  }
}

interface Checkpoint {
  requests?: string[];
  current?: string;
  tried?: string[];
  files?: string[];
  completed?: string[];
  decisions?: string[];
  ran?: string[];
  blockers?: string[];
  next?: string[];
  notes?: string;
}

/** Move every timestamp written since `realSince` to `fake` (keeping their order). */
function retime(db: Db, realSince: string, fake: string): void {
  // checkpoints are immutable to agents; the demo builder may backdate them
  const lock = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'checkpoints_immutable'",
    )
    .get() as { sql: string } | undefined;
  if (lock) db.exec("DROP TRIGGER checkpoints_immutable");
  try {
    shiftTimes(db, realSince, fake);
  } finally {
    if (lock) db.exec(lock.sql);
  }
}

function shiftTimes(db: Db, realSince: string, fake: string): void {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'record_fts%'",
    )
    .all() as { name: string }[];
  for (const { name } of tables) {
    const cols = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[])
      .map((c) => c.name)
      .filter((c) => c.endsWith("_at"));
    for (const c of cols) {
      db.prepare(
        `UPDATE ${name} SET ${c} = strftime('%Y-%m-%dT%H:%M:%fZ', julianday(?) + (julianday(${c}) - julianday(?)))
         WHERE ${c} >= ?`,
      ).run(fake, realSince, realSince);
    }
  }
}

// ---- the sample project's files -------------------------------------------------------

const FILES = {
  deployDoc: {
    ".tandem/deploy.md": `# Deploy (recipe-box)

This repo has no pull requests: one person, one main branch.

1. \`npm test\` passes on the task branch.
2. Merge the task branch into main with \`git merge --no-ff\`.
3. Run \`npm test\` again on main.
4. Tag the next minor version (\`git tag v1.<n>.0\`) and push main and the tag to origin.
`,
  },
  importCode: {
    "src/import.js": `import { saveRecipe } from "./store.js";

/** Fetch a JSON recipe from \`url\`, check its shape, and save it. */
export async function importRecipe(url, fetchFn = globalThis.fetch, file) {
  let res;
  try {
    res = await fetchFn(url);
  } catch (err) {
    throw new Error(\`couldn't fetch \${url}: \${err.message}\`);
  }
  if (!res.ok) throw new Error(\`couldn't fetch \${url}: HTTP \${res.status}\`);
  const recipe = await res.json();
  if (typeof recipe.name !== "string" || !recipe.name) throw new Error("the recipe has no name");
  if (!Array.isArray(recipe.ingredients)) throw new Error("the recipe has no ingredients list");
  saveRecipe(recipe, file);
  return recipe;
}
`,
  },
  importTests: {
    "test/import.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importRecipe } from "../src/import.js";
import { loadRecipes } from "../src/store.js";

const file = () => join(mkdtempSync(join(tmpdir(), "rb-")), "r.json");
const reply = (body, status = 200) => async () => ({
  ok: status < 400,
  status,
  json: async () => body,
});

test("a valid recipe is saved", async () => {
  const f = file();
  await importRecipe("https://x.test/p", reply({ name: "Pancakes", ingredients: ["egg"] }), f);
  assert.deepEqual(loadRecipes(f).map((r) => r.name), ["Pancakes"]);
});

test("a missing name is rejected", async () => {
  await assert.rejects(importRecipe("https://x.test/p", reply({ ingredients: [] }), file()), /no name/);
});

test("an HTTP error says which URL failed", async () => {
  await assert.rejects(importRecipe("https://x.test/p", reply({}, 404), file()), /x.test.p: HTTP 404/);
});
`,
  },
  importPlan: {
    "plans/import.md": `# Import recipes from a URL

\`recipe import <url>\` fetches a JSON recipe and saves it with saveRecipe.

## Steps
1. src/import.js: \`importRecipe(url, fetch = globalThis.fetch)\`. Fetch, parse, validate
   (name: string, ingredients: string[]), then saveRecipe.
2. src/cli.js: the \`import\` command; print "Imported <name>".

## Tests (test/import.test.js, a fake fetch)
- a valid recipe is saved
- a missing name is rejected with a clear message
- a network error says which URL failed
`,
  },
  start: {
    "package.json": `${JSON.stringify(
      {
        name: "recipe-box",
        version: "0.0.1",
        type: "module",
        bin: { recipe: "src/cli.js" },
        scripts: { test: "node --test" },
      },
      null,
      2,
    )}\n`,
    "README.md": "# recipe-box\n\nA tiny command-line recipe box. Work in progress.\n",
    "src/cli.js": `#!/usr/bin/env node\nconsole.log("recipe-box: coming soon");\n`,
    "test/smoke.test.js": `import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("the project runs its tests", () => assert.ok(true));\n`,
    ".gitignore": "data/\nnode_modules/\n",
  },
  store: {
    "src/store.js": `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const defaultFile = () => join(process.cwd(), "data", "recipes.json");

export function loadRecipes(file = defaultFile()) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}

export function saveRecipe(recipe, file = defaultFile()) {
  const all = loadRecipes(file).filter((r) => r.name !== recipe.name);
  all.push(recipe);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(all, null, 2));
  return all;
}
`,
    "test/store.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRecipes, saveRecipe } from "../src/store.js";

test("saves and reloads a recipe", () => {
  const file = join(mkdtempSync(join(tmpdir(), "rb-")), "r.json");
  saveRecipe({ name: "Pancakes", ingredients: ["flour", "egg"] }, file);
  assert.deepEqual(loadRecipes(file).map((r) => r.name), ["Pancakes"]);
});

test("a missing file is an empty box", () => {
  assert.deepEqual(loadRecipes("/nonexistent/recipes.json"), []);
});
`,
  },
  search: {
    "src/search.js": `/** Recipes that use every one of \`terms\` (case-insensitive). */
export function searchRecipes(recipes, terms) {
  const want = terms.map((t) => t.toLowerCase());
  return recipes.filter((r) => {
    const have = r.ingredients.map((i) => i.toLowerCase());
    return want.every((w) => have.includes(w));
  });
}
`,
  },
  searchTests: {
    "test/search.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { searchRecipes } from "../src/search.js";

const box = [
  { name: "Pancakes", ingredients: ["flour", "egg", "milk"] },
  { name: "Omelette", ingredients: ["egg", "cheese"] },
  { name: "Toast", ingredients: ["bread"] },
];
const names = (rs) => rs.map((r) => r.name);

test("one term", () => assert.deepEqual(names(searchRecipes(box, ["egg"])), ["Pancakes", "Omelette"]));
test("several terms must all match", () =>
  assert.deepEqual(names(searchRecipes(box, ["egg", "milk"])), ["Pancakes"]));
test("no match", () => assert.deepEqual(searchRecipes(box, ["tofu"]), []));
test("case-insensitive", () => assert.deepEqual(names(searchRecipes(box, ["BREAD"])), ["Toast"]));
test("no terms matches everything", () => assert.equal(searchRecipes(box, []).length, 3));
`,
  },
  searchRanked: {
    "src/search.js": `/** Recipes that use every one of \`terms\` (case-insensitive), fewest extra ingredients first. */
export function searchRecipes(recipes, terms) {
  const want = terms.map((t) => t.toLowerCase());
  return recipes
    .filter((r) => {
      const have = r.ingredients.map((i) => i.toLowerCase());
      return want.every((w) => have.includes(w));
    })
    .map((r, i) => ({ r, i }))
    .sort((a, b) => a.r.ingredients.length - b.r.ingredients.length || a.i - b.i)
    .map(({ r }) => r);
}
`,
    "test/search.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { searchRecipes } from "../src/search.js";

const box = [
  { name: "Pancakes", ingredients: ["flour", "egg", "milk"] },
  { name: "Omelette", ingredients: ["egg", "cheese"] },
  { name: "Toast", ingredients: ["bread"] },
];
const names = (rs) => rs.map((r) => r.name);

test("one term, fewest extra ingredients first", () => assert.deepEqual(names(searchRecipes(box, ["egg"])), ["Omelette", "Pancakes"]));
test("several terms must all match", () =>
  assert.deepEqual(names(searchRecipes(box, ["egg", "milk"])), ["Pancakes"]));
test("no match", () => assert.deepEqual(searchRecipes(box, ["tofu"]), []));
test("case-insensitive", () => assert.deepEqual(names(searchRecipes(box, ["BREAD"])), ["Toast"]));
test("no terms matches everything", () => assert.equal(searchRecipes(box, []).length, 3));
`,
  },
  exportBroken: {
    "src/export.js": `/** A recipe as Markdown. */
export function toMarkdown(recipe) {
  const lines = ["## Ingredients", ...recipe.ingredients.map((i) => \`- \${i}\`)];
  if (recipe.steps?.length) lines.push("", "## Steps", ...recipe.steps.map((s, n) => \`\${n + 1}. \${s}\`));
  return lines.join("\\n");
}
`,
    "test/export.test.js": `import { test } from "node:test";
import assert from "node:assert/strict";
import { toMarkdown } from "../src/export.js";

test("starts with the recipe name as a heading", () => {
  const md = toMarkdown({ name: "Pancakes", ingredients: ["flour"] });
  assert.equal(md.split("\\n")[0], "# Pancakes");
});

test("lists ingredients", () => {
  assert.match(toMarkdown({ name: "x", ingredients: ["flour", "egg"] }), /- flour\\n- egg/);
});
`,
  },
  exportFixed: {
    "src/export.js": `/** A recipe as Markdown. */
export function toMarkdown(recipe) {
  const lines = [\`# \${recipe.name}\`, "", "## Ingredients", ...recipe.ingredients.map((i) => \`- \${i}\`)];
  if (recipe.steps?.length) lines.push("", "## Steps", ...recipe.steps.map((s, n) => \`\${n + 1}. \${s}\`));
  return lines.join("\\n");
}
`,
  },
  cliWip: {
    "src/cli.js": `#!/usr/bin/env node
import { saveRecipe } from "./store.js";

const [cmd, ...args] = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(\`--\${name}\`);
  return i === -1 ? undefined : args[i + 1];
};

if (cmd === "add") {
  const ingredients = (flag("ingredients") ?? "").split(",").filter(Boolean);
  saveRecipe({ name: args[0], ingredients, tags: (flag("tags") ?? "").split(",").filter(Boolean) });
  console.log(\`added \${args[0]}\`);
} else {
  // TODO: list
  console.log("usage: recipe add <name> --ingredients a,b [--tags t]");
}
`,
  },
  cli: {
    "src/cli.js": `#!/usr/bin/env node
import { toMarkdown } from "./export.js";
import { searchRecipes } from "./search.js";
import { loadRecipes, saveRecipe } from "./store.js";

const [cmd, ...args] = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(\`--\${name}\`);
  return i === -1 ? undefined : args[i + 1];
};
const list = (s) => (s ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

if (cmd === "add") {
  saveRecipe({ name: args[0], ingredients: list(flag("ingredients")), tags: list(flag("tags")) });
  console.log(\`added \${args[0]}\`);
} else if (cmd === "list") {
  const tag = flag("tag")?.toLowerCase();
  const rs = loadRecipes().filter((r) => !tag || r.tags?.includes(tag));
  console.log(rs.length ? rs.map((r) => \`- \${r.name}\`).join("\\n") : "no recipes yet: recipe add …");
} else if (cmd === "search") {
  for (const r of searchRecipes(loadRecipes(), args)) console.log(\`- \${r.name}\`);
} else if (cmd === "export") {
  const r = loadRecipes().find((x) => x.name === args[0]);
  console.log(r ? toMarkdown(r) : \`no recipe named \${args[0]}\`);
} else {
  console.log("usage: recipe add|list|search|export");
}
`,
  },
  readme: {
    "README.md": `# recipe-box

A tiny command-line recipe box.

    recipe add Pancakes --ingredients flour,egg,milk --tags breakfast
    recipe list --tag breakfast
    recipe search egg milk
    recipe export Pancakes > pancakes.md

Recipes live in \`data/recipes.json\`. Run the tests with \`npm test\`.
`,
  },
  notes: {
    "CHANGELOG.md": `# Changelog

## 1.0.0

- Store recipes in a JSON file
- \`add\`, \`list --tag\`, \`search\` (ranked), \`export\` to Markdown
`,
  },
};

/** The finished CLI plus `recipe import <url>` (stage 4's write step). */
function cliWithImport(): Record<string, string> {
  const cli = FILES.cli["src/cli.js"]
    .replace(
      'import { toMarkdown } from "./export.js";',
      'import { toMarkdown } from "./export.js";\nimport { importRecipe } from "./import.js";',
    )
    .replace(
      '} else if (cmd === "export") {',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text for the sample CLI
      '} else if (cmd === "import") {\n  const r = await importRecipe(args[0]);\n  console.log(`Imported ${r.name}`);\n} else if (cmd === "export") {',
    )
    .replace("add|list|search|export", "add|list|search|import|export");
  return { "src/cli.js": cli };
}
