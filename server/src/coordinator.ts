// In-memory coordination state for the terminal-driven flow, where the user's
// Claude Code session is the conductor. The server doesn't spawn or run sessions
// here — it just tracks which goal is open, which terminal owns which subtask,
// and which saved subtasks are waiting for the main session to integrate.

export interface SubtaskOwner {
  /** The goal the subtask belongs to. */
  goalSlug: string;
  /** The subtask's slug (its `<slug>.md` file under the goal folder). */
  subtaskSlug: string;
}

export class Coordinator {
  private openSlug: string | null = null;
  /** terminal session id → the subtask that terminal created. */
  private owners = new Map<string, SubtaskOwner>();
  /** goalSlug → subtask slugs saved but not yet integrated by the main session. */
  private inbox = new Map<string, Set<string>>();

  getOpen(): string | null {
    return this.openSlug;
  }

  /** Set the open goal. Returns the previous open goal and the subtasks still
   *  owned on it (parked — their terminals weren't closed). */
  open(slug: string): { previous: string | null; parked: SubtaskOwner[] } {
    const previous = this.openSlug;
    const parked = previous ? this.subtasksForGoal(previous) : [];
    this.openSlug = slug;
    return { previous, parked };
  }

  registerSubtask(sessionId: string, goalSlug: string, subtaskSlug: string): void {
    this.owners.set(sessionId, { goalSlug, subtaskSlug });
  }

  ownerOf(sessionId: string): SubtaskOwner | undefined {
    return this.owners.get(sessionId);
  }

  /** Queue the owner's subtask for integration. Returns it, or undefined if the
   *  session doesn't own a subtask. */
  markSaved(sessionId: string): SubtaskOwner | undefined {
    const o = this.owners.get(sessionId);
    if (!o) return undefined;
    let set = this.inbox.get(o.goalSlug);
    if (!set) this.inbox.set(o.goalSlug, (set = new Set()));
    set.add(o.subtaskSlug);
    return o;
  }

  /** Save + release ownership (the subtask terminal is done). */
  close(sessionId: string): SubtaskOwner | undefined {
    const o = this.markSaved(sessionId);
    if (o) this.owners.delete(sessionId);
    return o;
  }

  inboxFor(goalSlug: string): string[] {
    return [...(this.inbox.get(goalSlug) ?? [])];
  }

  ackInbox(goalSlug: string, slugs: string[]): void {
    const set = this.inbox.get(goalSlug);
    if (set) for (const s of slugs) set.delete(s);
  }

  /** Subtasks currently owned (still open in some terminal) for a goal. */
  subtasksForGoal(goalSlug: string): SubtaskOwner[] {
    return [...this.owners.values()].filter((o) => o.goalSlug === goalSlug);
  }

  /** Every subtask still open in some terminal, across all goals. */
  allSubtasks(): SubtaskOwner[] {
    return [...this.owners.values()];
  }

  /** Close the open goal: clear it and report the subtasks still open on it.
   *  Returns null if no goal is open. */
  clearOpen(): { slug: string; parked: SubtaskOwner[] } | null {
    const slug = this.openSlug;
    if (!slug) return null;
    const parked = this.subtasksForGoal(slug);
    this.openSlug = null;
    return { slug, parked };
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
