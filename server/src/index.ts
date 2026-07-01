import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { History, slugify } from "./history.js";
import { nextStage, prevStage, isAdvancing } from "./stages.js";
import { Coordinator, firstUnusedSuggestion, type RequestKind } from "./coordinator.js";

// The user's Claude Code session is the conductor; this server is a coordination
// + state store. It runs no AI — it tracks the open goal, stages, git branch, the
// subtask inbox, and a queue of command requests that a /conductor-watch terminal
// fulfills. State is persisted so it survives restarts.

const PORT = Number(process.env.PORT ?? 4000);
const SCOPE_DIR = path.resolve(process.env.WORK_DIR ?? process.cwd());
const history = new History(SCOPE_DIR);
const now = () => new Date().toISOString();

const statePath = () => path.join(history.root, ".conductor-state.json");
async function saveState() {
  try {
    await writeFile(statePath(), JSON.stringify(coord.toState(), null, 2), "utf8");
  } catch {
    /* best-effort persistence */
  }
}
const coord = new Coordinator(() => void saveState());

/** The single goal (if any) currently past Plan — holder of the advancing slot. */
async function findAdvancingGoal(): Promise<{ slug: string; title: string } | null> {
  const goals = await history.listGoals();
  const g = goals.find((x) => isAdvancing(x.stage));
  return g ? { slug: g.slug, title: g.title } : null;
}

/** Advance to the next stage or step back to the previous one (by slug, on disk).
 *  Plan→Write enforces the single-advancing-slot invariant and snapshots the plan. */
async function changeStage(slug: string, dir: "advance" | "back"): Promise<{ ok: boolean; error?: string; stage?: string }> {
  if (!(await history.exists(slug))) return { ok: false, error: "Goal not found." };
  const { stage } = await history.readMeta(slug);
  const target = dir === "advance" ? nextStage(stage) : prevStage(stage);
  if (!target) {
    return { ok: false, error: dir === "advance" ? "Already at the final stage (Deploy)." : "Already at the first stage (Plan)." };
  }
  if (stage === "Plan" && target === "Write") {
    const advancing = await findAdvancingGoal();
    if (advancing && advancing.slug !== slug) {
      return { ok: false, error: `"${advancing.title}" is in Write/Test/Deploy — move it back to Plan first.` };
    }
    await history.snapshotPlanForWrite(slug, now());
  }
  await history.setStage(slug, target);
  return { ok: true, stage: target };
}

async function readOr(p: string): Promise<string> {
  try {
    return await readFile(p, "utf8");
  } catch {
    return "";
  }
}
/** Full view of one goal — doc + on-disk paths + subtasks + suggestions + changes. */
async function goalDetail(slug: string) {
  const meta = await history.readMeta(slug);
  const saved = await history.listSavedSubtasks(slug);
  const subtasks = [];
  for (const s of saved) subtasks.push({ slug: s.slug, title: s.title, content: await readOr(history.subtaskPath(slug, s.slug)) });
  return {
    ok: true as const,
    slug,
    title: meta.title,
    stage: meta.stage,
    branch: meta.branch,
    open: coord.getOpen() === slug,
    goalDocPath: history.goalDocPath(slug),
    suggestionsPath: history.suggestionsPath(slug),
    changesByFilePath: history.changesByFilePath(slug),
    changesBySubtaskPath: history.changesBySubtaskPath(slug),
    doc: await readOr(history.goalDocPath(slug)),
    suggestions: await history.readSuggestions(slug),
    subtasks,
    pending: coord.inboxFor(slug),
    changesByFile: await readOr(history.changesByFilePath(slug)),
    changesBySubtask: await readOr(history.changesBySubtaskPath(slug)),
  };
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
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return JSON.parse((await readBody(req)).toString() || "{}");
}
function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const httpServer = createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  try {
    if (req.method === "GET" && url.pathname === "/") {
      return json(res, 200, { ok: true, service: "claude-conductor", openSlug: coord.getOpen() });
    }

    // List goals (+ open flag, stage, branch).
    if (req.method === "GET" && url.pathname === "/conductor/goals") {
      const goals = await history.listGoals();
      const open = coord.getOpen();
      return json(res, 200, { ok: true, openSlug: open, goals: goals.map((g) => ({ ...g, open: g.slug === open })) });
    }

    // Every subtask still open in some terminal, across goals (with titles).
    if (req.method === "GET" && url.pathname === "/conductor/subtasks") {
      const open = coord.getOpen();
      const titleCache = new Map<string, string>();
      const goalTitle = async (slug: string) => {
        if (!titleCache.has(slug)) titleCache.set(slug, (await history.readMeta(slug)).title);
        return titleCache.get(slug)!;
      };
      const subtasks = [];
      for (const o of coord.allSubtasks()) {
        subtasks.push({ goalSlug: o.goalSlug, goalTitle: await goalTitle(o.goalSlug), subtaskSlug: o.subtaskSlug, title: o.title, open: o.goalSlug === open });
      }
      return json(res, 200, { ok: true, openSlug: open, subtasks });
    }

    // Open a goal: reopen if it already exists, else create. Refuses while a goal
    // is already open (close it first).
    if (req.method === "POST" && url.pathname === "/conductor/goal") {
      const body = await readJson(req);
      const title = String(body.title ?? "").trim().slice(0, 50);
      if (!title) return json(res, 400, { error: "title is required" });
      if (coord.getOpen()) {
        return json(res, 409, { error: "Close the current goal first (/conductor-close)." });
      }
      const mainSessionId = body.sessionId ? String(body.sessionId) : null;
      await history.ensure();
      const slug = slugify(title);
      if (await history.exists(slug)) {
        coord.open(slug, mainSessionId);
        const meta = await history.readMeta(slug);
        return json(res, 200, {
          ok: true,
          kind: "reopened",
          slug,
          dir: history.goalDir(slug),
          goalDocPath: history.goalDocPath(slug),
          suggestionsPath: history.suggestionsPath(slug),
          stage: meta.stage,
          branch: meta.branch,
          pending: coord.inboxFor(slug),
        });
      }
      const branch = body.branch ? String(body.branch).trim() : null;
      try {
        await history.createGoal(title, now(), branch);
      } catch (e) {
        return json(res, 409, { error: String(e instanceof Error ? e.message : e) });
      }
      coord.open(slug, mainSessionId);
      return json(res, 200, {
        ok: true,
        kind: "created",
        slug,
        dir: history.goalDir(slug),
        goalDocPath: history.goalDocPath(slug),
        suggestionsPath: history.suggestionsPath(slug),
        branch,
      });
    }

    // Advance/step-back the open goal's stage (slug defaults to the open goal).
    if (req.method === "POST" && url.pathname === "/conductor/stage") {
      const body = await readJson(req);
      const slug = String(body.slug ?? coord.getOpen() ?? "").trim();
      const dir = body.dir === "back" ? "back" : "advance";
      if (!slug) return json(res, 400, { error: "no open goal / slug" });
      const r = await changeStage(slug, dir);
      return json(res, r.ok ? 200 : 409, r.ok ? { ok: true, stage: r.stage } : { error: r.error });
    }

    // Register a subtask for the open goal (this terminal owns it). No title/desc
    // → take the first unused suggested subtask.
    if (req.method === "POST" && url.pathname === "/conductor/subtask") {
      const body = await readJson(req);
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      // Don't let the main conductor terminal plan subtasks itself (the watcher
      // sets viaWatch so web-queued subtasks aren't blocked).
      if (!body.viaWatch && sessionId === coord.mainSession()) {
        return json(res, 409, { error: "Run /conductor-subtask in a separate terminal (not the main conductor session)." });
      }
      const arg = String(body.arg ?? "").trim();
      let title = "";
      let description = "";
      let reopen = false;
      if (!arg) {
        // No arg → the next unclaimed suggested subtask.
        const taken = new Set((await history.listSavedSubtasks(goalSlug)).map((s) => s.slug));
        for (const o of coord.subtasksForGoal(goalSlug)) taken.add(o.subtaskSlug);
        const pick = firstUnusedSuggestion(await history.readSuggestions(goalSlug), taken, slugify);
        if (!pick) return json(res, 409, { error: "No suggested subtasks left — pass a description." });
        title = pick.title;
        description = pick.description;
      } else if (/^\d+$/.test(arg)) {
        // Numeric → the Nth suggested subtask (1-based).
        const pick = (await history.readSuggestions(goalSlug))[parseInt(arg, 10) - 1];
        if (!pick) return json(res, 409, { error: `No suggested subtask #${arg}.` });
        title = pick.title;
        const saved = (await history.listSavedSubtasks(goalSlug)).find((s) => s.slug === slugify(title));
        if (saved) reopen = true; // already planned → reopen
        else description = pick.description;
      } else {
        const argSlug = slugify(arg);
        const saved = (await history.listSavedSubtasks(goalSlug)).find((s) => s.slug === argSlug);
        if (saved) {
          reopen = true; // existing subtask title → reopen it
          title = saved.title;
        } else {
          title = arg.slice(0, 50); // new subtask described by the arg
          description = arg;
        }
      }
      const subSlug = slugify(title);
      coord.registerSubtask(sessionId, goalSlug, subSlug, title);
      return json(res, 200, {
        ok: true,
        title,
        description,
        reopen,
        dir: history.goalDir(goalSlug),
        subtaskPath: history.subtaskPath(goalSlug, subSlug),
        parentDocPath: history.goalDocPath(goalSlug),
      });
    }

    // Save (keep working) or save+close this terminal's subtask.
    if (req.method === "POST" && (url.pathname === "/conductor/subtask/save" || url.pathname === "/conductor/subtask/close")) {
      const body = await readJson(req);
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const closing = url.pathname.endsWith("/close");
      const o = closing ? coord.close(sessionId) : coord.markSaved(sessionId);
      if (!o) return json(res, 409, { error: "This terminal doesn't own a subtask — run /conductor-subtask first." });
      return json(res, 200, { ok: true, subtaskSlug: o.subtaskSlug, goalSlug: o.goalSlug, closed: closing, openSlug: coord.getOpen() });
    }

    // Context-aware close: this terminal's subtask if it owns one, else the open goal.
    if (req.method === "POST" && url.pathname === "/conductor/close") {
      const body = await readJson(req);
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

    // Save without closing: subtask → queue + keep ownership; else the open goal
    // (the agent rewrites the goal doc; server just confirms context).
    if (req.method === "POST" && url.pathname === "/conductor/save") {
      const body = await readJson(req);
      const sessionId = String(body.sessionId ?? "").trim();
      if (!sessionId) return json(res, 400, { error: "sessionId is required" });
      const owned = coord.markSaved(sessionId);
      if (owned) {
        return json(res, 200, { ok: true, kind: "subtask", subtaskSlug: owned.subtaskSlug, goalSlug: owned.goalSlug, subtaskPath: history.subtaskPath(owned.goalSlug, owned.subtaskSlug) });
      }
      const open = coord.getOpen();
      if (!open) return json(res, 409, { error: "Nothing to save — no subtask owned and no goal open." });
      const meta = await history.readMeta(open);
      return json(res, 200, { ok: true, kind: "goal", slug: open, title: meta.title, goalDocPath: history.goalDocPath(open) });
    }

    // A terminating Claude Code session auto-saves its subtask (SessionEnd hook).
    if (req.method === "POST" && url.pathname === "/conductor/session-end") {
      const body = await readJson(req);
      const o = coord.close(String(body.sessionId ?? "").trim());
      return json(res, 200, { ok: true, saved: !!o, subtaskSlug: o?.subtaskSlug });
    }

    // May this session write code right now? A conductor session whose goal is in
    // Plan cannot; anything else (incl. non-conductor sessions) may.
    if (req.method === "GET" && url.pathname === "/conductor/can-write") {
      const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
      const owner = coord.ownerOf(sessionId);
      const goalSlug = owner ? owner.goalSlug : sessionId && sessionId === coord.mainSession() ? coord.getOpen() : null;
      if (!goalSlug) return json(res, 200, { ok: true, allow: true });
      const meta = await history.readMeta(goalSlug);
      return json(res, 200, { ok: true, allow: meta.stage !== "Plan" });
    }

    // Fully delete a goal (refuses the open goal; the command/UI confirm first).
    if (req.method === "POST" && url.pathname === "/conductor/goal/delete") {
      const body = await readJson(req);
      const slug = String(body.slug ?? "").trim();
      if (!slug) return json(res, 400, { error: "slug is required" });
      if (!(await history.exists(slug))) return json(res, 404, { error: "Goal not found." });
      if (coord.getOpen() === slug) return json(res, 409, { error: "Close the goal before deleting it." });
      await history.deleteGoal(slug);
      coord.removeGoal(slug);
      return json(res, 200, { ok: true });
    }

    // Refresh a subtask terminal with the parent goal's current plan.
    if (req.method === "POST" && url.pathname === "/conductor/sync") {
      const body = await readJson(req);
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

    // Saved subtasks awaiting integration into the open goal.
    if (req.method === "GET" && url.pathname === "/conductor/inbox") {
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      const items = coord.inboxFor(goalSlug).map((s) => ({ slug: s, path: history.subtaskPath(goalSlug, s) }));
      return json(res, 200, { ok: true, goalSlug, items });
    }
    if (req.method === "POST" && url.pathname === "/conductor/inbox/ack") {
      const body = await readJson(req);
      const goalSlug = coord.getOpen();
      if (!goalSlug) return json(res, 409, { error: "Open a goal first." });
      coord.ackInbox(goalSlug, Array.isArray(body.slugs) ? (body.slugs as unknown[]).map(String) : []);
      return json(res, 200, { ok: true });
    }

    // Full view of one goal (for the dashboard + commands): doc + paths + subtasks.
    if (req.method === "GET" && url.pathname === "/conductor/goal") {
      const slug = (url.searchParams.get("slug") ?? "").trim();
      if (!slug) return json(res, 400, { error: "slug is required" });
      if (!(await history.exists(slug))) return json(res, 404, { error: "Goal not found." });
      return json(res, 200, await goalDetail(slug));
    }
    // Same, for the currently-open goal (one call — used by section/suggest/changes commands).
    if (req.method === "GET" && url.pathname === "/conductor/open") {
      const slug = coord.getOpen();
      if (!slug) return json(res, 409, { error: "No goal is open." });
      return json(res, 200, await goalDetail(slug));
    }

    // ---- Request queue (web buttons → /conductor-watch terminal) ----
    if (req.method === "POST" && url.pathname === "/conductor/request") {
      const body = await readJson(req);
      const kind = body.kind;
      const KINDS = ["goal", "subtask", "integrate", "section", "suggest", "changes"];
      if (typeof kind !== "string" || !KINDS.includes(kind)) {
        return json(res, 400, { error: `kind must be one of ${KINDS.join(" | ")}` });
      }
      const args = body.args && typeof body.args === "object" ? (body.args as Record<string, unknown>) : {};
      const r = coord.enqueue(kind as RequestKind, args, now());
      return json(res, 200, { ok: true, id: r.id });
    }
    if (req.method === "GET" && url.pathname === "/conductor/requests") {
      return json(res, 200, { ok: true, requests: coord.pendingRequests() });
    }
    if (req.method === "GET" && url.pathname === "/conductor/request") {
      const id = (url.searchParams.get("id") ?? "").trim();
      const r = coord.getRequest(id);
      if (!r) return json(res, 404, { error: "request not found" });
      return json(res, 200, { ok: true, request: r });
    }
    if (req.method === "POST" && url.pathname === "/conductor/request/claim") {
      const body = await readJson(req);
      const r = coord.claimRequest(String(body.id ?? ""));
      if (!r) return json(res, 409, { error: "request not pending (missing or already claimed)" });
      return json(res, 200, { ok: true, request: r });
    }
    if (req.method === "POST" && url.pathname === "/conductor/request/result") {
      const body = await readJson(req);
      const r = coord.setRequestResult(String(body.id ?? ""), {
        result: body.result != null ? String(body.result) : undefined,
        error: body.error != null ? String(body.error) : undefined,
      });
      if (!r) return json(res, 404, { error: "request not found" });
      return json(res, 200, { ok: true, request: r });
    }

    json(res, 404, { error: "not found" });
  } catch (err) {
    json(res, 500, { error: String(err instanceof Error ? err.message : err) });
  }
});

httpServer.listen(PORT, async () => {
  await history.ensure();
  // Restore persisted coordination state (open goal, ownership, inbox, queue).
  try {
    coord.loadState(JSON.parse(await readFile(statePath(), "utf8")));
  } catch {
    /* no prior state */
  }
  console.log(`[server] claude-conductor coordination store on http://localhost:${PORT}`);
  console.log(`[server] WORK_DIR: ${SCOPE_DIR}`);
  console.log(`[server] goal history: ${history.root}`);
});
