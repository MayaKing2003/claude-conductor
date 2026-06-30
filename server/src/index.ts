import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import path from "node:path";
import { forkSession } from "@anthropic-ai/claude-agent-sdk";
import { startParent, checkClaude, exploreAndPropose, type Parent, type CommandSink } from "./conductor.js";
import { startChild, type Child, type ChildOpts } from "./child.js";
import { detectLdTools } from "./ldtools.js";
import { detectRepoRoot } from "./scope.js";
import { History, slugify } from "./history.js";
import { nextStage, prevStage, isAdvancing } from "./stages.js";
import { Coordinator, firstUnusedSuggestion } from "./coordinator.js";
import { newGoalCommand, openGoalCommand, closeGoalCommand } from "./instructions.js";
import type { ClientMsg, ServerMsg, SubtaskMeta, SavedSubtask, GoalPlans, Suggestion, Stage } from "./protocol.js";

const PORT = Number(process.env.PORT ?? 4000);
// The folder the conductor was launched in is the SCOPE folder — the boundary for
// any code changes it eventually applies, and where goal history lives. The planner
// explores the whole REPO around it (read-only); REPO_ROOT is the cwd for sessions.
const SCOPE_DIR = path.resolve(process.env.WORK_DIR ?? process.cwd());
const REPO_ROOT = detectRepoRoot(SCOPE_DIR);
const SCOPE_REL = path.relative(REPO_ROOT, SCOPE_DIR) || ".";
const LD_TOOLS = detectLdTools(SCOPE_DIR);
const history = new History(SCOPE_DIR);
// Coordination state for the terminal-driven flow (the user's Claude Code session
// is the conductor; the server just tracks open goal / subtask ownership / inbox).
const coord = new Coordinator();

let counter = 0;
const nextId = () => `st-${++counter}`;
const now = () => new Date().toISOString();

// ---- Singleton server state (one active goal at a time — req #10) ----
const clients = new Set<WebSocket>();
let activeGoal: { slug: string; title: string; dir: string; stage: Stage } | null = null;
let parent: Parent | null = null;
let parentLog = "";
let goalDoc: string | null = null;
let changesDoc: string | null = null; // conductor's suggested code changes
let savedSubtasks: SavedSubtask[] = [];
let plans: GoalPlans = { goalPlan: null, subtaskPlans: [] };
let suggestions: Suggestion[] = [];
let claudeOk = false;
let draftReady = false; // conductor finished its initial goal exploration?
const children = new Map<string, { child: Child; title: string; slug: string }>();
const subtaskMetas = new Map<string, SubtaskMeta>();
const finishing = new Set<string>();

function broadcast(msg: ServerMsg) {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(data);
}

// ---- Command tracking (cancel + timing/tokens) ----
let cmdCounter = 0;
const commandCancels = new Map<string, () => void>();
function makeSink(owner: string): CommandSink {
  return {
    start(label, cancel) {
      const id = `cmd-${++cmdCounter}`;
      commandCancels.set(id, cancel);
      broadcast({ type: "command_started", id, owner, label, startedAt: Date.now() });
      return id;
    },
    finish(id, info) {
      commandCancels.delete(id);
      broadcast({
        type: "command_finished",
        id,
        owner,
        status: info.status,
        durationMs: info.durationMs,
        outputTokens: info.outputTokens,
        costUsd: info.costUsd,
      });
    },
  };
}

/** Path of a goal's folder/doc relative to REPO_ROOT (the conductor's cwd). */
const relGoalDir = (slug: string) => path.relative(REPO_ROOT, history.goalDir(slug)) || ".";
const relGoalDoc = (slug: string) => path.join(relGoalDir(slug), `${slug}.md`);

async function refreshGoalDoc() {
  if (!activeGoal) return;
  try {
    goalDoc = (await readFile(history.goalDocPath(activeGoal.slug), "utf8")).trim();
    broadcast({ type: "goal_doc", text: goalDoc });
  } catch {
    /* not written yet */
  }
}

const changesDocPath = (slug: string) => path.join(history.goalDir(slug), `${slug}-changes.md`);

async function refreshChangesDoc() {
  if (!activeGoal) return;
  try {
    changesDoc = (await readFile(changesDocPath(activeGoal.slug), "utf8")).trim();
    broadcast({ type: "changes_doc", text: changesDoc });
  } catch {
    /* not written yet */
  }
}

async function broadcastGoals() {
  broadcast({ type: "goals_list", goals: await history.listGoals() });
}

async function refreshPlans() {
  if (!activeGoal) {
    plans = { goalPlan: null, subtaskPlans: [] };
    return;
  }
  plans = await history.listPlans(activeGoal.slug);
}

/** Load structured suggestions, dropping any already created as a subtask. */
async function refreshSuggestions() {
  if (!activeGoal) {
    suggestions = [];
    return;
  }
  const all = await history.readSuggestions(activeGoal.slug);
  const taken = new Set<string>([...subtaskMetas.values()].map((m) => m.slug));
  for (const s of savedSubtasks) taken.add(s.slug);
  suggestions = all.filter((s) => !taken.has(slugify(s.title)));
}

function setMeta(id: string, patch: Partial<SubtaskMeta> & Pick<SubtaskMeta, "id">) {
  const prev = subtaskMetas.get(id);
  subtaskMetas.set(id, { ...(prev ?? { title: "", slug: "", status: "briefed" }), ...patch } as SubtaskMeta);
}

function startParentFor(dir: string, seedSessionId: string | null = null) {
  parentLog = "";
  parent = startParent(
    REPO_ROOT,
    dir,
    SCOPE_DIR,
    (text) => {
      parentLog += text;
      broadcast({ type: "parent_output", text });
    },
    () => broadcast({ type: "parent_idle" }),
    makeSink("parent"),
    LD_TOOLS,
    seedSessionId,
  );
}

/** Fork a raw (e.g. terminal) session id into a private branch to seed a goal
 *  conductor with. Returns null if absent or unforkable — never resumes the
 *  caller's session directly. */
async function forkSeed(raw: unknown): Promise<string | null> {
  if (!raw) return null;
  try {
    const { sessionId } = await forkSession(String(raw), { dir: REPO_ROOT });
    return sessionId;
  } catch {
    return null;
  }
}

function resetGoalState() {
  for (const { child } of children.values()) void child.interrupt().catch(() => {});
  children.clear();
  subtaskMetas.clear();
  savedSubtasks = [];
  plans = { goalPlan: null, subtaskPlans: [] };
  suggestions = [];
  draftReady = false;
  parentLog = "";
  goalDoc = null;
  changesDoc = null;
}

/** Detach the live workspace from the current goal WITHOUT the close-summary
 *  ceremony — used when switching to/opening another goal. The detached goal's
 *  stage + docs persist on disk; a goal in the advancing slot keeps its stage
 *  (its Write input is the snapshot, not the live session). */
function detachActiveGoal() {
  resetGoalState();
  parent = null;
  activeGoal = null;
}

/** The single goal (if any) currently past Plan — holder of the advancing slot. */
async function findAdvancingGoal(): Promise<{ slug: string; title: string } | null> {
  const goals = await history.listGoals();
  const g = goals.find((x) => isAdvancing(x.stage));
  return g ? { slug: g.slug, title: g.title } : null;
}

/** Advance to the next stage or step back to the previous one. Operates on disk
 *  by slug, so it works whether or not the goal is the live one. Plan→Write
 *  enforces the single-advancing-slot invariant and snapshots the plan. */
async function changeStage(slug: string, dir: "advance" | "back"): Promise<{ ok: boolean; error?: string }> {
  if (!(await history.exists(slug))) return { ok: false, error: "Goal not found." };
  const { title, stage } = await history.readMeta(slug);
  const target = dir === "advance" ? nextStage(stage) : prevStage(stage);
  if (!target) {
    return { ok: false, error: dir === "advance" ? "Already at the final stage (Deploy)." : "Already at the first stage (Plan)." };
  }
  // Entering the advancing slot (Plan→Write): only one goal may be past Plan.
  if (stage === "Plan" && target === "Write") {
    const advancing = await findAdvancingGoal();
    if (advancing && advancing.slug !== slug) {
      return { ok: false, error: `"${advancing.title}" is in Write/Test/Deploy — move it back to Plan first.` };
    }
    await history.snapshotPlanForWrite(slug, now());
  }
  await history.setStage(slug, target);
  if (activeGoal && activeGoal.slug === slug) activeGoal.stage = target;
  broadcast({ type: "goal_stage_changed", slug, stage: target });
  await broadcastGoals();
  broadcast({ type: "status", text: `"${title}" moved to ${target}.` });
  return { ok: true };
}

// ---- Goal lifecycle ----

async function createGoal(
  title: string,
  opts: { description?: string; contextFile?: string; seedSessionId?: string | null },
): Promise<{ ok: boolean; error?: string; slug?: string }> {
  const clean = title.trim().slice(0, 50);
  if (!clean) return { ok: false, error: "Goal title is required." };

  await history.ensure();
  let slug: string;
  try {
    ({ slug } = await history.createGoal(clean, now()));
  } catch (e) {
    return { ok: false, error: String(e instanceof Error ? e.message : e) }; // unique-title (req #5)
  }

  // Switching the live workspace to the new goal — detach the previous one (its
  // stage + docs persist; a Write/Test/Deploy goal keeps its slot via snapshot).
  detachActiveGoal();
  activeGoal = { slug, title: clean, dir: history.goalDir(slug), stage: "Plan" };
  // When seeded (auto-generated goal), the conductor forks the intake
  // exploration instead of starting cold.
  startParentFor(activeGoal.dir, opts.seedSessionId ?? null);
  broadcast({ type: "goal_opened", slug, title: clean, stage: "Plan", savedSubtasks: [], plans, suggestions: [], ready: false });
  await broadcastGoals();
  broadcast({ type: "status", text: `Conductor drafting "${clean}"…` });

  void parent!
    .send(
      newGoalCommand({
        title: clean,
        goalDoc: relGoalDoc(slug),
        description: opts.description,
        contextFile: opts.contextFile,
      }),
    )
    .then(async () => {
      await refreshGoalDoc();
      await refreshSuggestions();
      broadcast({ type: "suggested_subtasks", items: suggestions });
      draftReady = true;
      broadcast({ type: "goal_ready" });
    });
  return { ok: true, slug };
}

/**
 * Generate-from-current-exploration: explore the project now, let the conductor
 * propose the whole goal (title + description), then open it — seeding the
 * conductor with a fork of that exploration so it isn't redone.
 */
async function createGoalAuto(
  seedSessionId: string | null = null,
  focus: string | null = null,
): Promise<{ ok: boolean; error?: string; slug?: string }> {
  await history.ensure();
  broadcast({
    type: "status",
    text: seedSessionId
      ? "Proposing a goal from your terminal session's exploration…"
      : "Exploring your project to propose a goal…",
  });

  const proposal = await exploreAndPropose(REPO_ROOT, LD_TOOLS, seedSessionId, focus);
  if (!proposal.title) {
    broadcast({ type: "error", text: "Couldn't propose a goal from the current project — try creating one manually." });
    return { ok: false, error: "no proposal" };
  }

  // Ensure the proposed title is unique on disk.
  let title = proposal.title.slice(0, 50);
  let n = 2;
  while (await history.exists(slugify(title))) {
    title = `${proposal.title.slice(0, 46)} ${n++}`.slice(0, 50);
  }

  // Fork the proposal/intake exploration so the new conductor inherits it.
  let goalSeed: string | null = null;
  if (proposal.sessionId) {
    try {
      ({ sessionId: goalSeed } = await forkSession(proposal.sessionId, { dir: REPO_ROOT }));
    } catch {
      goalSeed = null;
    }
  }
  console.log(`[auto-goal] proposed "${title}" ${goalSeed ? `(seeded from ${seedSessionId ? "terminal" : "intake"} ${goalSeed.slice(0, 8)})` : "(no seed)"}`);

  return createGoal(title, { description: proposal.description, seedSessionId: goalSeed });
}

async function openGoal(slug: string): Promise<{ ok: boolean; error?: string }> {
  if (activeGoal && activeGoal.slug === slug) return { ok: true };
  if (!(await history.exists(slug))) return { ok: false, error: "Goal not found." };

  const meta = await history.readMeta(slug);
  // Any goal can be opened anytime — switch the live workspace, detaching the
  // previous goal (no close-summary; its stage + docs persist).
  detachActiveGoal();
  activeGoal = { slug, title: meta.title, dir: history.goalDir(slug), stage: meta.stage };
  savedSubtasks = await history.listSavedSubtasks(slug);
  await refreshPlans();
  await refreshSuggestions();
  draftReady = true; // a reopened goal already finished its initial exploration
  startParentFor(activeGoal.dir);
  await refreshGoalDoc();
  await refreshChangesDoc();
  broadcast({ type: "goal_opened", slug, title: meta.title, stage: meta.stage, savedSubtasks, plans, suggestions, ready: true });
  broadcast({ type: "status", text: `Resuming "${meta.title}"…` });

  void parent!.send(openGoalCommand({ title: meta.title, goalDoc: relGoalDoc(slug) })).then(refreshGoalDoc);
  return { ok: true };
}

async function closeGoal(): Promise<{ ok: boolean; error?: string }> {
  if (!activeGoal) return { ok: false, error: "No goal is open." };
  const { slug } = activeGoal;
  broadcast({ type: "status", text: "Writing the goal summary and closing…" });
  if (parent) {
    try {
      await parent.send(closeGoalCommand({ goalDoc: relGoalDoc(slug) }));
    } catch {
      /* still close */
    }
  }
  resetGoalState();
  parent = null;
  activeGoal = null;
  broadcast({ type: "goal_closed", slug });
  await broadcastGoals();
  return { ok: true };
}

// ---- Subtasks ----

async function createSubtask(title: string, description: string, opts: { seedSessionId?: string | null } = {}) {
  if (!parent || !activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  if (!draftReady) {
    broadcast({ type: "error", text: "Wait for the conductor to finish its initial exploration." });
    return;
  }
  const clean = title.trim().slice(0, 50);
  if (!clean) {
    broadcast({ type: "error", text: "Subtask title is required." });
    return;
  }
  const slug = slugify(clean);
  const id = nextId();
  // The explorer inherits an already-explored session so it doesn't re-think:
  // by default the conductor's, but a terminal session can seed its own.
  let forkSid: string | null = null;
  let source = "conductor";
  if (opts.seedSessionId) {
    try {
      ({ sessionId: forkSid } = await forkSession(opts.seedSessionId, { dir: REPO_ROOT }));
      source = "terminal session";
    } catch {
      forkSid = null;
    }
  }
  if (!forkSid) forkSid = await parent.fork();
  broadcast({ type: "status", text: `Starting explorer for "${clean}" (inheriting ${source} context)…` });
  console.log(`[fork] explorer "${clean}" ${forkSid ? `inherits ${source} session ${forkSid.slice(0, 8)}` : "(no fork — fresh session)"}`);
  spawnChild(id, clean, slug, { forkSid, title: clean, description });
}

function spawnChild(id: string, title: string, slug: string, opts: ChildOpts) {
  if (!activeGoal) return;
  const child = startChild(
    slug,
    REPO_ROOT,
    activeGoal.dir,
    (text) => broadcast({ type: "subtask_output", id, text }),
    () => {
      // turn completed -> idle (don't override a save/close in progress)
      const m = subtaskMetas.get(id);
      if (m && m.status === "running") {
        setMeta(id, { id, status: "idle" });
        broadcast({ type: "subtask_status", id, status: "idle" });
      }
    },
    makeSink(id),
    LD_TOOLS,
    opts,
  );
  children.set(id, { child, title, slug });
  setMeta(id, { id, title, slug, description: opts.description, status: "running" });
  broadcast({ type: "subtask_started", id, title, slug, description: opts.description });
}

async function reopenSubtask(slug: string) {
  if (!parent || !activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  try {
    await access(history.subtaskPath(activeGoal.slug, slug)); // prior record must exist
  } catch {
    broadcast({ type: "error", text: `No saved subtask ${slug}.md` });
    return;
  }
  const id = nextId();
  const title = slug.replace(/-/g, " ");
  broadcast({ type: "status", text: `Resuming "${title}" (inheriting conductor context)…` });
  const forkSid = await parent.fork();
  spawnChild(id, title, slug, { forkSid, title, reopen: true });
}

/** Close = auto-save: finalize a full summary, ingest it, then stop the child. */
async function saveSubtask(id: string) {
  if (finishing.has(id)) return;
  const entry = children.get(id);
  if (!entry) return;
  finishing.add(id);
  setMeta(id, { id, status: "saving" });
  broadcast({ type: "subtask_status", id, status: "saving" });
  try {
    await entry.child.save();
  } catch {
    /* even if save errors, still stop + ingest what we have */
  }
  const findings = await entry.child.collectFindings();
  await entry.child.interrupt().catch(() => {});
  children.delete(id);
  subtaskMetas.delete(id);
  if (parent) {
    await parent.ingestFindings(entry.title, findings);
    broadcast({ type: "findings_ingested", id, title: entry.title });
  }
  broadcast({ type: "subtask_closed", id, reason: "saved" });
  if (activeGoal) {
    savedSubtasks = await history.listSavedSubtasks(activeGoal.slug);
    broadcast({ type: "saved_subtasks", items: savedSubtasks });
    await broadcastGoals();
  }
  finishing.delete(id);
}

/** Send a running subtask up to the conductor WITHOUT closing it: the explorer
 *  saves its in-depth findings to <slug>.md, then the conductor READS that file
 *  and integrates the exploration into the overall goal plan. */
async function ingestSubtask(id: string) {
  const entry = children.get(id);
  if (!entry) {
    broadcast({ type: "error", text: "Subtask not found (it may have closed)." });
    return;
  }
  if (!parent) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  broadcast({ type: "status", text: `Saving "${entry.title}" findings and sending them to the conductor…` });
  // Ask the explorer to write a fresh, full summary to <slug>.md — but if it's
  // still mid-exploration, don't block forever: fall back to its current notes
  // (it writes the file incrementally) after a timeout.
  const saved = await Promise.race([
    entry.child
      .save()
      .then(() => true)
      .catch(() => false),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 60000)),
  ]);
  if (!saved) {
    broadcast({ type: "status", text: `"${entry.title}" is still exploring — sending its current notes to the conductor.` });
  }
  // Conductor reads <slug>.md and folds it into <goal>-plan.md.
  await parent.integrateSubtask(entry.title, entry.slug);
  await refreshPlans();
  await refreshGoalDoc();
  broadcast({ type: "findings_ingested", id, title: entry.title });
  broadcast({ type: "status", text: `Conductor integrated "${entry.title}" into the overall goal plan.` });
}

/** Have the conductor write concrete suggested code changes to <goal>-changes.md.
 *  `inScopeOnly` re-plans an approach confined to the scope folder. */
async function suggestChanges(inScopeOnly = false): Promise<{ ok: boolean; error?: string }> {
  if (!parent || !activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return { ok: false, error: "Open a goal first." };
  }
  if (!draftReady) {
    broadcast({ type: "error", text: "Wait for the conductor to finish its initial exploration." });
    return { ok: false, error: "Wait for the conductor to finish its initial exploration." };
  }
  broadcast({
    type: "status",
    text: inScopeOnly
      ? `Conductor re-planning changes within \`${SCOPE_REL}\`…`
      : "Conductor drafting suggested code changes…",
  });
  await parent.suggestChanges(inScopeOnly);
  await refreshChangesDoc();
  broadcast({ type: "status", text: "Suggested code changes written to the goal folder." });
  return { ok: true };
}

/** Delete a subtask entirely: cancel if running, then remove its files. */
async function deleteSubtask(slug: string) {
  if (!activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  // If it's currently running, stop it and drop it from the live list.
  for (const [id, entry] of children) {
    if (entry.slug === slug) {
      await entry.child.interrupt().catch(() => {});
      children.delete(id);
      subtaskMetas.delete(id);
      broadcast({ type: "subtask_closed", id, reason: "deleted" });
    }
  }
  await history.deleteSubtask(activeGoal.slug, slug);
  savedSubtasks = await history.listSavedSubtasks(activeGoal.slug);
  broadcast({ type: "saved_subtasks", items: savedSubtasks });
  await broadcastGoals();
}

async function deleteGoal(slug: string) {
  if (activeGoal && activeGoal.slug === slug) {
    broadcast({ type: "error", text: "Close the goal before deleting it." });
    return;
  }
  await history.deleteGoal(slug);
  await broadcastGoals();
}

async function savePlan(scope: "goal" | "subtask", id?: string) {
  if (!parent || !activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  if (scope === "goal") {
    broadcast({ type: "status", text: "Conductor writing the goal plan…" });
    await parent.writeGoalPlan();
    let content = "";
    try {
      content = await readFile(history.goalPlanPath(activeGoal.slug), "utf8");
    } catch {
      broadcast({ type: "error", text: "Goal plan was not written." });
      return;
    }
    await refreshPlans();
    broadcast({ type: "plan_saved", scope: "goal", content });
    return;
  }
  const meta = id ? subtaskMetas.get(id) : undefined;
  if (!meta) {
    broadcast({ type: "error", text: "Subtask not found for plan." });
    return;
  }
  await mkdir(history.planDir(activeGoal.slug), { recursive: true });
  broadcast({ type: "status", text: `Conductor writing the plan for "${meta.title}"…` });
  await parent.writeSubtaskPlan(meta.title, meta.slug);
  let content = "";
  try {
    content = await readFile(history.subtaskPlanPath(activeGoal.slug, meta.slug), "utf8");
  } catch {
    broadcast({ type: "error", text: `Plan for ${meta.slug} was not written.` });
    return;
  }
  await refreshPlans();
  broadcast({ type: "plan_saved", scope: "subtask", slug: meta.slug, content });
}

async function editPlan(scope: "goal" | "subtask", id: string | undefined, instruction: string) {
  if (!parent || !activeGoal) {
    broadcast({ type: "error", text: "Open a goal first." });
    return;
  }
  if (!instruction.trim()) return;
  if (scope === "goal") {
    const rel = path.join(relGoalDir(activeGoal.slug), `${activeGoal.slug}-plan.md`);
    broadcast({ type: "status", text: "Updating the goal plan…" });
    await parent.send(
      `Update the file \`${rel}\` according to this instruction, preserving everything still relevant:\n\n${instruction}\n\nWrite only that file.`,
    );
    let content = "";
    try {
      content = await readFile(history.goalPlanPath(activeGoal.slug), "utf8");
    } catch {
      broadcast({ type: "error", text: "Goal plan was not written." });
      return;
    }
    await refreshPlans();
    broadcast({ type: "plan_saved", scope: "goal", content });
    return;
  }
  const meta = id ? subtaskMetas.get(id) : undefined;
  if (!meta) {
    broadcast({ type: "error", text: "Subtask not found for plan edit." });
    return;
  }
  await mkdir(history.planDir(activeGoal.slug), { recursive: true });
  const rel = path.join(relGoalDir(activeGoal.slug), "plan", `${meta.slug}-plan.md`);
  broadcast({ type: "status", text: `Updating the plan for "${meta.title}"…` });
  await parent.send(
    `Update the file \`${rel}\` according to this instruction, preserving everything still relevant:\n\n${instruction}\n\nWrite only that file.`,
  );
  let content = "";
  try {
    content = await readFile(history.subtaskPlanPath(activeGoal.slug, meta.slug), "utf8");
  } catch {
    broadcast({ type: "error", text: `Plan for ${meta.slug} was not written.` });
    return;
  }
  await refreshPlans();
  broadcast({ type: "plan_saved", scope: "subtask", slug: meta.slug, content });
}

// ---- HTTP ----

function cors(res: ServerResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
}
function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[^A-Za-z0-9._-]/g, "_") || "upload";
}
function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const httpServer = createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/goals") {
      return json(res, 200, { goals: await history.listGoals() });
    }
    if (req.method === "POST" && url.pathname === "/goals") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const title = String(body.title ?? "").trim();
      if (!title) return json(res, 400, { error: "title is required" });
      const seedSessionId = await forkSeed(body.seedSessionId);
      const r = await createGoal(title, {
        description: body.description?.toString().trim() || undefined,
        seedSessionId,
      });
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, slug: r.slug } : { error: r.error });
    }
    // Generate-from-exploration. Optional `seedSessionId` (e.g. a terminal Claude
    // session) makes the conductor inherit that session's exploration; optional
    // `focus` biases the proposed goal.
    if (req.method === "POST" && url.pathname === "/goals/auto") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const seed = body.seedSessionId ? String(body.seedSessionId) : null;
      const focus = body.focus ? String(body.focus).trim() : null;
      const r = await createGoalAuto(seed, focus || null);
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, slug: r.slug } : { error: r.error });
    }
    // Add a subtask to the currently-open goal. Optional `seedSessionId` lets a
    // terminal session hand its exploration to the explorer instead of the conductor's.
    if (req.method === "POST" && url.pathname === "/subtasks") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const title = String(body.title ?? "").trim();
      const description = String(body.description ?? "").trim();
      if (!title) return json(res, 400, { error: "title is required" });
      if (!activeGoal) return json(res, 409, { error: "Open a goal in the conductor first." });
      if (!draftReady) return json(res, 409, { error: "Wait for the conductor's initial exploration to finish." });
      const seed = body.seedSessionId ? String(body.seedSessionId) : null;
      await createSubtask(title, description, { seedSessionId: seed });
      return json(res, 200, { ok: true, slug: slugify(title.slice(0, 50)) });
    }
    // Have the conductor (re)write its suggested code changes for the open goal.
    // `inScopeOnly` re-plans an approach confined to the scope folder.
    if (req.method === "POST" && url.pathname === "/changes") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const inScopeOnly = Boolean(body.inScopeOnly);
      const r = await suggestChanges(inScopeOnly);
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, changes: changesDoc ?? "" } : { error: r.error });
    }
    // Advance a goal to the next stage or step it back to the previous one.
    if (req.method === "POST" && url.pathname === "/stage") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const slug = String(body.slug ?? "").trim();
      const dir = body.dir === "back" ? "back" : "advance";
      if (!slug) return json(res, 400, { error: "slug is required" });
      const r = await changeStage(slug, dir);
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true } : { error: r.error });
    }
    if (req.method === "POST" && url.pathname === "/goals/file") {
      const title = (url.searchParams.get("title") ?? "").trim();
      const name = sanitizeFilename(url.searchParams.get("name") ?? "upload");
      if (!title) return json(res, 400, { error: "title is required" });
      const bytes = await readBody(req);
      if (bytes.length === 0) return json(res, 400, { error: "empty file" });
      // Create the goal folder first, then drop the context file inside it.
      await history.ensure();
      let slug: string;
      try {
        ({ slug } = await history.createGoal(title.slice(0, 50), now()));
      } catch (e) {
        return json(res, 409, { error: String(e instanceof Error ? e.message : e) });
      }
      await mkdir(path.join(history.goalDir(slug), "_context"), { recursive: true });
      await writeFile(path.join(history.goalDir(slug), "_context", name), bytes);
      // Reuse createGoal's wiring by opening the freshly-made folder manually.
      detachActiveGoal();
      activeGoal = { slug, title: title.slice(0, 50), dir: history.goalDir(slug), stage: "Plan" };
      startParentFor(activeGoal.dir);
      broadcast({ type: "goal_opened", slug, title: activeGoal.title, stage: "Plan", savedSubtasks: [], plans, suggestions: [], ready: false });
      await broadcastGoals();
      void parent!
        .send(
          newGoalCommand({
            title: activeGoal.title,
            goalDoc: relGoalDoc(slug),
            contextFile: path.join(relGoalDir(slug), "_context", name),
          }),
        )
        .then(async () => {
          await refreshGoalDoc();
          await refreshSuggestions();
          broadcast({ type: "suggested_subtasks", items: suggestions });
          draftReady = true;
          broadcast({ type: "goal_ready" });
        });
      return json(res, 200, { ok: true, slug });
    }
    // ---- Terminal-driven conductor (the Claude Code session is the conductor) ----
    // The server coordinates; the agent writes the goal/subtask markdown directly.
    if (req.method === "GET" && url.pathname === "/conductor/goals") {
      const goals = await history.listGoals();
      const open = coord.getOpen();
      return json(res, 200, { ok: true, openSlug: open, goals: goals.map((g) => ({ ...g, open: g.slug === open })) });
    }
    // Every subtask still open in some terminal, across goals.
    if (req.method === "GET" && url.pathname === "/conductor/subtasks") {
      const open = coord.getOpen();
      const subtasks = coord
        .allSubtasks()
        .map((o) => ({ goalSlug: o.goalSlug, subtaskSlug: o.subtaskSlug, open: o.goalSlug === open }));
      return json(res, 200, { ok: true, openSlug: open, subtasks });
    }
    if (req.method === "POST" && url.pathname === "/conductor/goal") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const title = String(body.title ?? "").trim().slice(0, 50);
      if (!title) return json(res, 400, { error: "title is required" });
      const branch = body.branch ? String(body.branch).trim() : null;
      await history.ensure();
      let slug: string;
      try {
        ({ slug } = await history.createGoal(title, now(), branch));
      } catch (e) {
        return json(res, 409, { error: String(e instanceof Error ? e.message : e) });
      }
      coord.open(slug);
      return json(res, 200, {
        ok: true,
        slug,
        dir: history.goalDir(slug),
        goalDocPath: history.goalDocPath(slug),
        suggestionsPath: history.suggestionsPath(slug),
        branch,
      });
    }
    if (req.method === "POST" && url.pathname === "/conductor/open") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const slug = String(body.slug ?? "").trim();
      if (!slug) return json(res, 400, { error: "slug is required" });
      if (!(await history.exists(slug))) return json(res, 404, { error: "Goal not found." });
      const { parked } = coord.open(slug);
      const meta = await history.readMeta(slug);
      return json(res, 200, {
        ok: true,
        slug,
        title: meta.title,
        stage: meta.stage,
        branch: meta.branch,
        dir: history.goalDir(slug),
        goalDocPath: history.goalDocPath(slug),
        pending: coord.inboxFor(slug),
        parked: parked.map((p) => p.subtaskSlug),
      });
    }
    if (req.method === "POST" && url.pathname === "/conductor/stage") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const slug = String(body.slug ?? coord.getOpen() ?? "").trim();
      const dir = body.dir === "back" ? "back" : "advance";
      if (!slug) return json(res, 400, { error: "no open goal / slug" });
      const r = await changeStage(slug, dir);
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true } : { error: r.error });
    }
    if (req.method === "POST" && url.pathname === "/conductor/subtask") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      let title = body.title ? String(body.title).trim().slice(0, 50) : "";
      let description = body.description ? String(body.description).trim() : "";
      if (!title && !description) {
        const suggs = await history.readSuggestions(goalSlug);
        const taken = new Set((await history.listSavedSubtasks(goalSlug)).map((s) => s.slug));
        for (const o of coord.subtasksForGoal(goalSlug)) taken.add(o.subtaskSlug);
        const pick = firstUnusedSuggestion(suggs, taken, slugify);
        if (!pick) return json(res, 409, { error: "No suggested subtasks left — pass a description." });
        title = pick.title;
        description = pick.description;
      }
      if (!title) title = description.split("\n")[0].slice(0, 50);
      const subSlug = slugify(title);
      coord.registerSubtask(sessionId, goalSlug, subSlug);
      return json(res, 200, {
        ok: true,
        slug: subSlug,
        goalSlug,
        title,
        description,
        dir: history.goalDir(goalSlug),
        subtaskPath: history.subtaskPath(goalSlug, subSlug),
        parentDocPath: history.goalDocPath(goalSlug),
      });
    }
    if (req.method === "POST" && (url.pathname === "/conductor/subtask/save" || url.pathname === "/conductor/subtask/close")) {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const closing = url.pathname.endsWith("/close");
      const o = closing ? coord.close(sessionId) : coord.markSaved(sessionId);
      if (!o) return json(res, 409, { error: "This terminal doesn't own a subtask — run /conductor-subtask first." });
      return json(res, 200, { ok: true, subtaskSlug: o.subtaskSlug, goalSlug: o.goalSlug, closed: closing, openSlug: coord.getOpen() });
    }
    // Context-aware close: this terminal's subtask if it owns one, else the open goal.
    if (req.method === "POST" && url.pathname === "/conductor/close") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const owned = coord.ownerOf(sessionId);
      if (owned) {
        coord.close(sessionId); // save + queue for integration + release ownership
        return json(res, 200, {
          ok: true,
          kind: "subtask",
          subtaskSlug: owned.subtaskSlug,
          goalSlug: owned.goalSlug,
          subtaskPath: history.subtaskPath(owned.goalSlug, owned.subtaskSlug),
        });
      }
      const closed = coord.clearOpen();
      if (!closed) {
        return json(res, 409, { error: "Nothing to close — this terminal doesn't own a subtask and no goal is open." });
      }
      const meta = await history.readMeta(closed.slug);
      return json(res, 200, {
        ok: true,
        kind: "goal",
        slug: closed.slug,
        title: meta.title,
        goalDocPath: history.goalDocPath(closed.slug),
        parked: closed.parked.map((p) => p.subtaskSlug),
      });
    }
    if (req.method === "POST" && url.pathname === "/conductor/sync") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const sessionId = String(body.sessionId ?? "").trim();
      const o = coord.ownerOf(sessionId);
      if (!o) return json(res, 409, { error: "This terminal doesn't own a subtask." });
      let doc = "";
      try {
        doc = await readFile(history.goalDocPath(o.goalSlug), "utf8");
      } catch {
        /* parent doc not written yet */
      }
      return json(res, 200, { ok: true, goalSlug: o.goalSlug, doc, openSlug: coord.getOpen() });
    }
    if (req.method === "GET" && url.pathname === "/conductor/inbox") {
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      const items = coord.inboxFor(goalSlug).map((s) => ({ slug: s, path: history.subtaskPath(goalSlug, s) }));
      return json(res, 200, { ok: true, goalSlug, items });
    }
    if (req.method === "POST" && url.pathname === "/conductor/inbox/ack") {
      const body = JSON.parse((await readBody(req)).toString() || "{}");
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      coord.ackInbox(goalSlug, Array.isArray(body.slugs) ? body.slugs.map(String) : []);
      return json(res, 200, { ok: true });
    }
    json(res, 404, { error: "not found" });
  } catch (err) {
    json(res, 500, { error: String(err instanceof Error ? err.message : err) });
  }
});

// ---- WebSocket ----

const wss = new WebSocketServer({ server: httpServer });

wss.on("connection", async (ws) => {
  clients.add(ws);
  console.log(`[server] client connected (${clients.size} total)`);
  const snapshot: ServerMsg = {
    type: "snapshot",
    goals: await history.listGoals(),
    scope: { repoRoot: REPO_ROOT, scopeDir: SCOPE_REL },
    activeGoal: activeGoal ? { slug: activeGoal.slug, title: activeGoal.title, stage: activeGoal.stage } : null,
    goalDoc,
    changesDoc,
    parentLog,
    subtasks: [...subtaskMetas.values()],
    savedSubtasks,
    plans,
    suggestions,
    claudeOk,
    ready: draftReady,
  };
  ws.send(JSON.stringify(snapshot));

  ws.on("message", async (data) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    const fail = (error?: string) =>
      ws.send(JSON.stringify({ type: "error", text: error ?? "error" } satisfies ServerMsg));
    try {
      switch (msg.type) {
        case "list_goals":
          ws.send(JSON.stringify({ type: "goals_list", goals: await history.listGoals() } satisfies ServerMsg));
          break;
        case "create_goal": {
          const r = await createGoal(msg.title, { description: msg.description });
          if (!r.ok) fail(r.error);
          break;
        }
        case "create_goal_auto": {
          const r = await createGoalAuto();
          if (!r.ok) fail(r.error);
          break;
        }
        case "open_goal": {
          const r = await openGoal(msg.slug);
          if (!r.ok) fail(r.error);
          break;
        }
        case "close_goal": {
          const r = await closeGoal();
          if (!r.ok) fail(r.error);
          break;
        }
        case "advance_stage": {
          const r = await changeStage(msg.slug, "advance");
          if (!r.ok) fail(r.error);
          break;
        }
        case "back_stage": {
          const r = await changeStage(msg.slug, "back");
          if (!r.ok) fail(r.error);
          break;
        }
        case "parent_message":
          if (parent) void parent.send(msg.text);
          else fail("Open a goal first.");
          break;
        case "derive_goal":
          if (parent && activeGoal)
            void parent
              .send(
                `Using everything you've explored, rewrite \`${relGoalDoc(activeGoal.slug)}\` with an updated, self-contained goal statement + current draft plan and suggested subtasks. Write only that file.`,
              )
              .then(refreshGoalDoc);
          else fail("Open a goal first.");
          break;
        case "create_subtask":
          await createSubtask(msg.title, msg.description);
          break;
        case "ingest_subtask":
          await ingestSubtask(msg.id);
          break;
        case "suggest_changes":
          await suggestChanges(msg.inScopeOnly ?? false);
          break;
        case "reopen_subtask":
          await reopenSubtask(msg.slug);
          break;
        case "save_subtask":
          await saveSubtask(msg.id);
          break;
        case "close_subtask":
          // Close now auto-saves (finalize summary + ingest + stop).
          await saveSubtask(msg.id);
          break;
        case "subtask_message": {
          const entry = children.get(msg.id);
          if (entry) void entry.child.send(msg.text);
          break;
        }
        case "cancel_command":
          commandCancels.get(msg.id)?.();
          break;
        case "delete_subtask":
          await deleteSubtask(msg.slug);
          break;
        case "delete_goal":
          await deleteGoal(msg.slug);
          break;
        case "save_plan":
          await savePlan(msg.scope, msg.scope === "subtask" ? msg.id : undefined);
          break;
        case "edit_plan":
          await editPlan(msg.scope, msg.scope === "subtask" ? msg.id : undefined, msg.instruction);
          break;
      }
    } catch (err) {
      broadcast({ type: "error", text: String(err instanceof Error ? err.message : err) });
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
    console.log(`[server] client disconnected (${clients.size} total)`);
  });
});

httpServer.listen(PORT, async () => {
  await history.ensure();
  console.log(`[server] http+ws listening on http://localhost:${PORT}`);
  console.log(`[server] scope folder (write boundary): ${SCOPE_DIR}`);
  console.log(`[server] repo root (read/explore):      ${REPO_ROOT}${REPO_ROOT === SCOPE_DIR ? "  (no .git above scope)" : ""}`);
  console.log(`[server] goal history: ${history.root}`);
  console.log(
    LD_TOOLS
      ? `[server] LaunchDarkly research tools ENABLED (read-only) via ${LD_TOOLS.command}`
      : `[server] LaunchDarkly research tools disabled (no research/ld found above the scope folder)`,
  );
  // Health check: confirm Claude is actually reachable, then tell connected clients.
  console.log("[server] checking Claude availability…");
  void checkClaude(REPO_ROOT).then((ok) => {
    claudeOk = ok;
    console.log(`[server] Claude ${ok ? "available ✓" : "UNAVAILABLE — log in to Claude Code"}`);
    broadcast({ type: "claude_status", ok });
  });
});
