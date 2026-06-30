import { mkdir, readFile, writeFile, readdir, stat, access, rm } from "node:fs/promises";
import path from "node:path";

// On-disk goal history. Lives in the directory the conductor server was launched
// in (WORK_DIR), so goals/subtasks persist and reload across sessions.
//
//   <WORK_DIR>/claude-conductor-goal-history/
//     <goal-slug>/
//       meta.json          { title, createdAt }
//       <goal-slug>.md     the goal doc
//       <subtask-slug>.md  per-subtask brief + findings + summary

export interface GoalMeta {
  slug: string;
  title: string;
  createdAt: string;
  subtaskCount: number;
}

/** title -> filesystem-safe slug, capped to 50 chars. */
export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "untitled"
  );
}

export interface GoalPlans {
  goalPlan: string | null;
  subtaskPlans: { slug: string; content: string }[];
}

export class History {
  /** <WORK_DIR>/claude-conductor */
  readonly base: string;
  /** <WORK_DIR>/claude-conductor/goal-history */
  readonly root: string;
  constructor(workDir: string) {
    this.base = path.join(workDir, "claude-conductor");
    this.root = path.join(this.base, "goal-history");
  }

  /** Create claude-conductor/goal-history if missing (mkdir -p makes the parent). */
  async ensure(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  goalDir(slug: string): string {
    return path.join(this.root, slug);
  }
  goalDocPath(slug: string): string {
    return path.join(this.root, slug, `${slug}.md`);
  }
  subtaskPath(goalSlug: string, subtaskSlug: string): string {
    return path.join(this.root, goalSlug, `${subtaskSlug}.md`);
  }
  metaPath(slug: string): string {
    return path.join(this.root, slug, "meta.json");
  }
  planDir(goalSlug: string): string {
    return path.join(this.root, goalSlug, "plan");
  }
  goalPlanPath(goalSlug: string): string {
    return path.join(this.root, goalSlug, `${goalSlug}-plan.md`);
  }
  subtaskPlanPath(goalSlug: string, subtaskSlug: string): string {
    return path.join(this.planDir(goalSlug), `${subtaskSlug}-plan.md`);
  }
  suggestionsPath(goalSlug: string): string {
    return path.join(this.root, goalSlug, "suggestions.json");
  }

  /** Read the conductor's structured suggested subtasks (defensive parse). */
  async readSuggestions(goalSlug: string): Promise<{ title: string; description: string }[]> {
    let raw: string;
    try {
      raw = await readFile(this.suggestionsPath(goalSlug), "utf8");
    } catch {
      return [];
    }
    const start = raw.indexOf("[");
    const end = raw.lastIndexOf("]");
    if (start === -1 || end === -1) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
      return [];
    }
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x) => ({
        title: String((x as { title?: unknown })?.title ?? "").trim().slice(0, 80),
        description: String((x as { description?: unknown })?.description ?? "").trim().slice(0, 400),
      }))
      .filter((s) => s.title)
      .slice(0, 20);
  }

  /** Read whichever plan files exist for a goal (for rendering on open). */
  async listPlans(goalSlug: string): Promise<GoalPlans> {
    let goalPlan: string | null = null;
    try {
      goalPlan = await readFile(this.goalPlanPath(goalSlug), "utf8");
    } catch {
      /* none */
    }
    const subtaskPlans: { slug: string; content: string }[] = [];
    let files: string[] = [];
    try {
      files = await readdir(this.planDir(goalSlug));
    } catch {
      /* no plan dir */
    }
    for (const f of files) {
      if (!f.endsWith("-plan.md")) continue;
      try {
        const content = await readFile(path.join(this.planDir(goalSlug), f), "utf8");
        subtaskPlans.push({ slug: f.replace(/-plan\.md$/, ""), content });
      } catch {
        /* skip */
      }
    }
    return { goalPlan, subtaskPlans };
  }

  async exists(slug: string): Promise<boolean> {
    try {
      await access(this.goalDir(slug));
      return true;
    } catch {
      return false;
    }
  }

  /** Create a goal folder + meta.json. Throws if the title is taken (req #5). */
  async createGoal(title: string, createdAt: string): Promise<{ slug: string }> {
    const slug = slugify(title);
    if (await this.exists(slug)) {
      throw new Error(`A goal titled "${title}" already exists.`);
    }
    await mkdir(this.goalDir(slug), { recursive: true });
    await writeFile(this.metaPath(slug), JSON.stringify({ title, createdAt }, null, 2), "utf8");
    return { slug };
  }

  async readMeta(slug: string): Promise<{ title: string; createdAt: string }> {
    try {
      const raw = await readFile(this.metaPath(slug), "utf8");
      const m = JSON.parse(raw);
      return { title: m.title ?? slug, createdAt: m.createdAt ?? "" };
    } catch {
      return { title: slug, createdAt: "" };
    }
  }

  /** Delete an entire goal folder. */
  async deleteGoal(slug: string): Promise<void> {
    await rm(this.goalDir(slug), { recursive: true, force: true });
  }

  /** Delete a subtask's record + its plan file (if present). */
  async deleteSubtask(goalSlug: string, subtaskSlug: string): Promise<void> {
    await rm(this.subtaskPath(goalSlug, subtaskSlug), { force: true });
    await rm(this.subtaskPlanPath(goalSlug, subtaskSlug), { force: true });
  }

  /**
   * Subtask slugs saved in a goal folder: top-level `.md` files EXCEPT the goal
   * doc (`<slug>.md`) and the goal plan (`<slug>-plan.md`). Subtask plans live in
   * the `plan/` subdir, so they aren't seen here.
   */
  async listSavedSubtasks(slug: string): Promise<{ slug: string; title: string }[]> {
    let entries: string[] = [];
    try {
      entries = await readdir(this.goalDir(slug));
    } catch {
      return [];
    }
    const exclude = new Set([`${slug}.md`, `${slug}-plan.md`]);
    return entries
      .filter((f) => f.endsWith(".md") && !exclude.has(f))
      .map((f) => {
        const s = f.replace(/\.md$/, "");
        return { slug: s, title: s.replace(/-/g, " ") };
      });
  }

  /** All goals, newest first. */
  async listGoals(): Promise<GoalMeta[]> {
    let entries: string[] = [];
    try {
      entries = await readdir(this.root);
    } catch {
      return [];
    }
    const goals: GoalMeta[] = [];
    for (const name of entries) {
      try {
        const s = await stat(this.goalDir(name));
        if (!s.isDirectory()) continue;
      } catch {
        continue;
      }
      const meta = await this.readMeta(name);
      const subs = await this.listSavedSubtasks(name);
      goals.push({ slug: name, title: meta.title, createdAt: meta.createdAt, subtaskCount: subs.length });
    }
    goals.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return goals;
  }
}
