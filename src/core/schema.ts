// SQLite schema, applied as ordered migrations tracked by `PRAGMA user_version`.
// Append new migrations to the end; never edit one that has shipped.

const now = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

export const TASK_LIFECYCLES = ["open", "closed", "archived"] as const;
export const SESSION_STATUSES = [
  "starting",
  "working",
  "waiting",
  "idle",
  "stopped",
  "unknown",
] as const;
export const HANDOFF_OUTCOMES = ["completed", "blocked", "failed"] as const;
export const CHECKPOINT_KINDS = ["manual", "auto"] as const;

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(", ");

// Every checkpoint item and handoff summary is a row in record_fts (section says which),
// kept in step by triggers so `tandem why` never sees a stale index.
const CHECKPOINT_SECTIONS: [string, string][] = [
  ["completed", "completed"],
  ["decision", "decisions"],
  ["blocker", "blockers"],
  ["next", "next_steps"],
];
const checkpointRows = (row: string) =>
  [
    ...CHECKPOINT_SECTIONS.map(
      ([section, col]) =>
        `INSERT INTO record_fts (text, section, task_id, source_id, created_at)
         SELECT value, '${section}', ${row}.task_id, ${row}.id, ${row}.created_at FROM json_each(${row}.${col});`,
    ),
    `INSERT INTO record_fts (text, section, task_id, source_id, created_at)
     SELECT ${row}.notes, 'note', ${row}.task_id, ${row}.id, ${row}.created_at WHERE ${row}.notes IS NOT NULL;`,
  ].join("\n");
const handoffRows = (row: string) =>
  `INSERT INTO record_fts (text, section, task_id, source_id, created_at)
   VALUES (${row}.summary, 'handoff', ${row}.child_task_id, ${row}.id, ${row}.created_at);`;
const ftsIndex = (kind: "checkpoint" | "handoff") => {
  const table = `${kind}s`;
  const section = kind === "checkpoint" ? "section <> 'handoff'" : "section = 'handoff'";
  return `
  CREATE TRIGGER ${kind}s_fts_insert AFTER INSERT ON ${table} BEGIN
    ${kind === "checkpoint" ? checkpointRows("new") : handoffRows("new")}
  END;
  CREATE TRIGGER ${kind}s_fts_delete AFTER DELETE ON ${table} BEGIN
    DELETE FROM record_fts WHERE source_id = old.id AND ${section};
  END;`;
};
const ftsBackfill = `
  INSERT INTO record_fts (text, section, task_id, source_id, created_at)
    SELECT j.value, s.section, c.task_id, c.id, c.created_at
    FROM checkpoints c
    JOIN (SELECT 'completed' AS section UNION ALL SELECT 'decision' UNION ALL SELECT 'blocker'
          UNION ALL SELECT 'next') s
    JOIN json_each(CASE s.section WHEN 'completed' THEN c.completed WHEN 'decision' THEN c.decisions
                   WHEN 'blocker' THEN c.blockers ELSE c.next_steps END) j;
  INSERT INTO record_fts (text, section, task_id, source_id, created_at)
    SELECT notes, 'note', task_id, id, created_at FROM checkpoints WHERE notes IS NOT NULL;
  INSERT INTO record_fts (text, section, task_id, source_id, created_at)
    SELECT summary, 'handoff', child_task_id, id, created_at FROM handoffs;`;

export const MIGRATIONS: readonly string[] = [
  // 1: initial schema
  `
  CREATE TABLE goals (
    id          INTEGER PRIMARY KEY,
    title       TEXT NOT NULL CHECK (length(trim(title)) > 0),
    created_at  TEXT NOT NULL DEFAULT ${now}
  );

  CREATE TABLE tasks (
    id              INTEGER PRIMARY KEY,
    goal_id         INTEGER NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
    parent_task_id  INTEGER REFERENCES tasks(id) ON DELETE RESTRICT,
    title           TEXT NOT NULL CHECK (length(trim(title)) > 0),
    instructions    TEXT NOT NULL DEFAULT '',
    lifecycle       TEXT NOT NULL DEFAULT 'open' CHECK (lifecycle IN (${list(TASK_LIFECYCLES)})),
    branch          TEXT,
    worktree_path   TEXT,
    base_ref        TEXT,
    created_at      TEXT NOT NULL DEFAULT ${now},
    updated_at      TEXT NOT NULL DEFAULT ${now}
  );
  CREATE INDEX tasks_goal ON tasks(goal_id);
  CREATE INDEX tasks_parent ON tasks(parent_task_id);

  -- One row per launch. id is our launch id (passed to the agent as TAM_SESSION_ID), so hook
  -- events from a stale process only ever touch their own, already-stopped row.
  -- claude_session_id is Claude Code's id; a resumed launch reuses it in a new row.
  CREATE TABLE sessions (
    id                 TEXT PRIMARY KEY,
    task_id            INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    claude_session_id  TEXT NOT NULL,
    tmux_pane          TEXT,
    cwd                TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'starting' CHECK (status IN (${list(SESSION_STATUSES)})),
    exit_reason        TEXT,
    started_at         TEXT NOT NULL DEFAULT ${now},
    updated_at         TEXT NOT NULL DEFAULT ${now},
    ended_at           TEXT
  );
  CREATE INDEX sessions_claude ON sessions(claude_session_id);
  -- At most one live (not stopped) session per task.
  CREATE UNIQUE INDEX sessions_one_active_per_task ON sessions(task_id) WHERE status <> 'stopped';

  -- List columns hold JSON arrays. Checkpoints are immutable once written.
  CREATE TABLE checkpoints (
    id            INTEGER PRIMARY KEY,
    task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    session_id    TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    kind          TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN (${list(CHECKPOINT_KINDS)})),
    completed     TEXT NOT NULL DEFAULT '[]' CHECK (json_type(completed) = 'array'),
    decisions     TEXT NOT NULL DEFAULT '[]' CHECK (json_type(decisions) = 'array'),
    verification  TEXT NOT NULL DEFAULT '[]' CHECK (json_type(verification) = 'array'),
    blockers      TEXT NOT NULL DEFAULT '[]' CHECK (json_type(blockers) = 'array'),
    next_steps    TEXT NOT NULL DEFAULT '[]' CHECK (json_type(next_steps) = 'array'),
    notes         TEXT,
    git_branch    TEXT,
    git_commit    TEXT,
    git_dirty     INTEGER CHECK (git_dirty IN (0, 1)),
    created_at    TEXT NOT NULL DEFAULT ${now}
  );
  CREATE INDEX checkpoints_task ON checkpoints(task_id, id);
  CREATE TRIGGER checkpoints_immutable BEFORE UPDATE ON checkpoints
  BEGIN
    SELECT RAISE(ABORT, 'checkpoints are immutable');
  END;

  CREATE TABLE handoffs (
    id              INTEGER PRIMARY KEY,
    child_task_id   INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    parent_task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    outcome         TEXT NOT NULL CHECK (outcome IN (${list(HANDOFF_OUTCOMES)})),
    summary         TEXT NOT NULL CHECK (length(trim(summary)) > 0),
    checkpoint_id   INTEGER REFERENCES checkpoints(id) ON DELETE SET NULL,
    git_branch      TEXT,
    git_commit      TEXT,
    delivered_at    TEXT,
    created_at      TEXT NOT NULL DEFAULT ${now}
  );
  CREATE INDEX handoffs_parent_undelivered ON handoffs(parent_task_id) WHERE delivered_at IS NULL;
  `,
  // 2: where Claude Code keeps the conversation, so resume can tell if it exists
  `ALTER TABLE sessions ADD COLUMN transcript_path TEXT;`,
  // 3: indexes for per-task lookups (the sidebar polls these), and when the status last
  // changed, so "needs you for 4m" is honest
  `
  CREATE INDEX sessions_task ON sessions(task_id, started_at);
  CREATE INDEX handoffs_child ON handoffs(child_task_id);
  ALTER TABLE sessions ADD COLUMN status_changed_at TEXT;
  UPDATE sessions SET status_changed_at = updated_at;
  `,
  // 4: drift nudges (throttled per session) and full-text search over the task record
  `
  ALTER TABLE sessions ADD COLUMN last_nudge_at TEXT;

  CREATE VIRTUAL TABLE record_fts USING fts5(
    text, section UNINDEXED, task_id UNINDEXED, source_id UNINDEXED, created_at UNINDEXED
  );
  ${ftsIndex("checkpoint")}
  ${ftsIndex("handoff")}
  ${ftsBackfill}
  `,
  // 5: tam re-runs a checkpoint's verification commands and keeps each run's results
  `
  CREATE TABLE verifications (
    id            INTEGER PRIMARY KEY,
    checkpoint_id INTEGER NOT NULL REFERENCES checkpoints(id) ON DELETE CASCADE,
    task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    verdict       TEXT NOT NULL CHECK (verdict IN ('verified', 'contradicted')),
    results       TEXT NOT NULL,
    git_commit    TEXT,
    git_dirty     INTEGER,
    ran_at        TEXT NOT NULL DEFAULT ${now}
  );
  CREATE INDEX verifications_checkpoint ON verifications(checkpoint_id);
  CREATE INDEX verifications_task ON verifications(task_id, ran_at);
  `,
  // 6: when the user last looked at each task, for "since you last looked"
  `
  CREATE TABLE task_views (
    task_id   INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    viewed_at TEXT NOT NULL
  );
  INSERT INTO task_views (task_id, viewed_at) SELECT id, ${now} FROM tasks;
  `,
  // 7: task chains: a task that starts by itself once the tasks it waits for finish
  `
  CREATE TABLE task_deps (
    task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    after_task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    fired_at      TEXT,
    -- delegated subtasks: create the worktree at start, from the finished sibling's commit
    worktree      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (task_id, after_task_id),
    CHECK (task_id != after_task_id)
  );
  CREATE INDEX task_deps_after ON task_deps(after_task_id);
  `,
  // 8: which coding agent runs a task (and ran each session): claude, codex, gemini
  `
  ALTER TABLE tasks ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude';
  ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude';
  `,
  // 9: per-repo settings (e.g. where to send phone notifications)
  `
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 10: links from tasks to tracker items (the GitHub issue a task came from, its PR)
  `
  CREATE TABLE task_links (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind    TEXT NOT NULL CHECK (kind IN ('issue', 'pr')),
    url     TEXT NOT NULL,
    PRIMARY KEY (task_id, kind),
    UNIQUE (kind, url)
  );
  `,
  // 11: skill steps: each run of a skill on a task (typed by the user or sent by Tandem)
  `
  CREATE TABLE steps (
    id          INTEGER PRIMARY KEY,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    run_id      INTEGER,
    skill       TEXT NOT NULL,
    input       TEXT NOT NULL DEFAULT '',
    mode        TEXT NOT NULL CHECK (mode IN ('step', 'auto')),
    status      TEXT NOT NULL CHECK (status IN ('sent', 'running', 'done', 'blocked', 'abandoned')),
    output      TEXT,
    summary     TEXT,
    created_at  TEXT NOT NULL DEFAULT ${now},
    started_at  TEXT,
    finished_at TEXT
  );
  CREATE INDEX steps_task ON steps(task_id, id);
  `,
  // 12: flow runs: skills run in order, each step starting when the last one finished
  `
  CREATE TABLE flow_runs (
    id             INTEGER PRIMARY KEY,
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    skills         TEXT NOT NULL,
    input          TEXT NOT NULL DEFAULT '',
    position       INTEGER NOT NULL DEFAULT 0,
    status         TEXT NOT NULL
                   CHECK (status IN ('queued', 'running', 'paused', 'done', 'blocked', 'stopped')),
    reason         TEXT,
    nudged_step_id INTEGER,
    created_at     TEXT NOT NULL DEFAULT ${now},
    updated_at     TEXT NOT NULL DEFAULT ${now}
  );
  CREATE INDEX flow_runs_task ON flow_runs(task_id, id);
  `,
  // 13: write leases: a subtask's claim on a file until its work lands (first come, first
  // served), and who was told to wait, so they can be woken when the way is clear
  `
  CREATE TABLE leases (
    id           INTEGER PRIMARY KEY,
    task_id      INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    path         TEXT NOT NULL,
    requested_at TEXT NOT NULL DEFAULT ${now},
    granted_at   TEXT,
    released_at  TEXT
  );
  CREATE UNIQUE INDEX leases_active ON leases(task_id, path) WHERE released_at IS NULL;
  CREATE INDEX leases_path ON leases(path, released_at, id);
  CREATE TABLE write_waits (
    task_id INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    label   TEXT NOT NULL,
    since   TEXT NOT NULL DEFAULT ${now}
  );
  `,
  // 14: chunk leases: a lease covers one top-level block of a file (`decl:<name>`,
  // `imports`) or the whole file (`*`), so subtasks can edit different parts at once
  `
  ALTER TABLE leases ADD COLUMN chunk TEXT NOT NULL DEFAULT '*';
  DROP INDEX leases_active;
  CREATE UNIQUE INDEX leases_active ON leases(task_id, path, chunk) WHERE released_at IS NULL;
  `,
  // 15: what a continuing session needs most (the person's requests, the work in progress,
  // what failed, the files), each session's context use, and its rollover state
  `
  ALTER TABLE checkpoints ADD COLUMN requests TEXT NOT NULL DEFAULT '[]' CHECK (json_type(requests) = 'array');
  ALTER TABLE checkpoints ADD COLUMN current TEXT;
  ALTER TABLE checkpoints ADD COLUMN tried TEXT NOT NULL DEFAULT '[]' CHECK (json_type(tried) = 'array');
  ALTER TABLE checkpoints ADD COLUMN files TEXT NOT NULL DEFAULT '[]' CHECK (json_type(files) = 'array');
  ALTER TABLE sessions ADD COLUMN context_pct REAL;
  ALTER TABLE sessions ADD COLUMN context_tokens INTEGER;
  ALTER TABLE sessions ADD COLUMN context_size INTEGER;
  ALTER TABLE sessions ADD COLUMN rollover TEXT CHECK (rollover IN ('due', 'asked', 'rolling', 'done'));
  ALTER TABLE sessions ADD COLUMN rollover_at TEXT;
  `,
  // 16: what the old session would have been told next (a flow's handoff, a write
  // wake-up), held back during the summary turn and given to the fresh session instead
  `
  ALTER TABLE sessions ADD COLUMN rollover_next TEXT;
  `,
];
