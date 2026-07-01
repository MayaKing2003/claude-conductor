// In-memory coordination state for the terminal-driven flow, where the user's
// Claude Code session is the conductor. The server doesn't run AI — it tracks the
// open goal, subtask ownership, the integration inbox, and a queue of command
// requests that a /conductor-watch terminal fulfills. State is serialized via
// toState()/loadState() so the server can persist it to disk and survive restarts.

export interface SubtaskOwner {
  /** The goal the subtask belongs to. */
  goalSlug: string;
  /** The subtask's slug (its `<slug>.md` file under the goal folder). */
  subtaskSlug: string;
  /** Display title (so callers/UI need not show the slug). */
  title: string;
}

/** A command the web asked to run; a /conductor-watch terminal claims + fulfills it. */
export type RequestKind = "goal" | "subtask" | "integrate" | "section" | "suggest" | "changes";
export interface CommandRequest {
  id: string;
  kind: RequestKind;
  /** Free-form args (e.g. { title } / { description } / {}). */
  args: Record<string, unknown>;
  status: "pending" | "running" | "done" | "error";
  result?: string;
  error?: string;
  createdAt: string;
}

export interface CoordinatorState {
  openSlug: string | null;
  mainSession: string | null;
  owners: [string, SubtaskOwner][];
  inbox: [string, string[]][];
  requests: CommandRequest[];
  reqCounter: number;
}

export class Coordinator {
  private openSlug: string | null = null;
  /** Session id that opened the current goal (the "main" conductor terminal). */
  private mainSessionId: string | null = null;
  /** terminal session id → the subtask that terminal created. */
  private owners = new Map<string, SubtaskOwner>();
  /** goalSlug → subtask slugs saved but not yet integrated by the main session. */
  private inbox = new Map<string, Set<string>>();
  private requests: CommandRequest[] = [];
  private reqCounter = 0;

  /** Called after any mutation so the host can persist (set by the server). */
  constructor(private onChange: () => void = () => {}) {}
  private changed() {
    this.onChange();
  }

  // ---- open goal ----
  getOpen(): string | null {
    return this.openSlug;
  }
  /** The session that opened the current goal (the main conductor terminal). */
  mainSession(): string | null {
    return this.mainSessionId;
  }
  open(slug: string, mainSessionId: string | null = null): { previous: string | null; parked: SubtaskOwner[] } {
    const previous = this.openSlug;
    const parked = previous ? this.subtasksForGoal(previous) : [];
    this.openSlug = slug;
    this.mainSessionId = mainSessionId;
    this.changed();
    return { previous, parked };
  }
  clearOpen(): { slug: string; parked: SubtaskOwner[] } | null {
    const slug = this.openSlug;
    if (!slug) return null;
    const parked = this.subtasksForGoal(slug);
    this.openSlug = null;
    this.mainSessionId = null;
    this.changed();
    return { slug, parked };
  }
  /** Purge all ownership + inbox for a goal (used when a goal is deleted). */
  removeGoal(goalSlug: string): void {
    for (const [sid, o] of this.owners) if (o.goalSlug === goalSlug) this.owners.delete(sid);
    this.inbox.delete(goalSlug);
    if (this.openSlug === goalSlug) {
      this.openSlug = null;
      this.mainSessionId = null;
    }
    this.changed();
  }

  // ---- subtask ownership ----
  registerSubtask(sessionId: string, goalSlug: string, subtaskSlug: string, title: string): void {
    this.owners.set(sessionId, { goalSlug, subtaskSlug, title });
    this.changed();
  }
  ownerOf(sessionId: string): SubtaskOwner | undefined {
    return this.owners.get(sessionId);
  }
  markSaved(sessionId: string): SubtaskOwner | undefined {
    const o = this.owners.get(sessionId);
    if (!o) return undefined;
    let set = this.inbox.get(o.goalSlug);
    if (!set) this.inbox.set(o.goalSlug, (set = new Set()));
    set.add(o.subtaskSlug);
    this.changed();
    return o;
  }
  close(sessionId: string): SubtaskOwner | undefined {
    const o = this.markSaved(sessionId);
    if (o) this.owners.delete(sessionId);
    this.changed();
    return o;
  }
  subtasksForGoal(goalSlug: string): SubtaskOwner[] {
    return [...this.owners.values()].filter((o) => o.goalSlug === goalSlug);
  }
  allSubtasks(): SubtaskOwner[] {
    return [...this.owners.values()];
  }

  // ---- integration inbox ----
  inboxFor(goalSlug: string): string[] {
    return [...(this.inbox.get(goalSlug) ?? [])];
  }
  ackInbox(goalSlug: string, slugs: string[]): void {
    const set = this.inbox.get(goalSlug);
    if (set) for (const s of slugs) set.delete(s);
    this.changed();
  }

  // ---- request queue (web → /conductor-watch) ----
  enqueue(kind: RequestKind, args: Record<string, unknown>, createdAt: string): CommandRequest {
    const r: CommandRequest = { id: `req-${++this.reqCounter}`, kind, args, status: "pending", createdAt };
    this.requests.push(r);
    this.changed();
    return r;
  }
  pendingRequests(): CommandRequest[] {
    return this.requests.filter((r) => r.status === "pending");
  }
  getRequest(id: string): CommandRequest | undefined {
    return this.requests.find((r) => r.id === id);
  }
  /** Mark a pending request running (returns undefined if missing or already claimed). */
  claimRequest(id: string): CommandRequest | undefined {
    const r = this.requests.find((x) => x.id === id);
    if (!r || r.status !== "pending") return undefined;
    r.status = "running";
    this.changed();
    return r;
  }
  setRequestResult(id: string, outcome: { result?: string; error?: string }): CommandRequest | undefined {
    const r = this.requests.find((x) => x.id === id);
    if (!r) return undefined;
    if (outcome.error != null) {
      r.status = "error";
      r.error = outcome.error;
    } else {
      r.status = "done";
      r.result = outcome.result ?? "";
    }
    this.changed();
    return r;
  }

  // ---- persistence ----
  toState(): CoordinatorState {
    return {
      openSlug: this.openSlug,
      mainSession: this.mainSessionId,
      owners: [...this.owners.entries()],
      inbox: [...this.inbox.entries()].map(([g, set]) => [g, [...set]] as [string, string[]]),
      requests: this.requests,
      reqCounter: this.reqCounter,
    };
  }
  loadState(s: Partial<CoordinatorState> | null | undefined): void {
    if (!s) return;
    this.openSlug = s.openSlug ?? null;
    this.mainSessionId = s.mainSession ?? null;
    this.owners = new Map(s.owners ?? []);
    this.inbox = new Map((s.inbox ?? []).map(([g, slugs]) => [g, new Set(slugs)]));
    this.requests = s.requests ?? [];
    this.reqCounter = s.reqCounter ?? 0;
  }
}

/** First suggested subtask whose slug isn't already taken. Used when
 *  /conductor-subtask is run with no description. */
export function firstUnusedSuggestion(
  suggestions: { title: string; description: string }[],
  takenSlugs: Set<string>,
  slugify: (s: string) => string,
): { title: string; description: string } | null {
  for (const s of suggestions) {
    if (!takenSlugs.has(slugify(s.title))) return s;
  }
  return null;
}
