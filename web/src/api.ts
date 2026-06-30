import type { GoalMeta, GoalDetail, OpenSubtask, CommandRequest } from "./types";

const BASE = "http://localhost:4000";

async function get<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  return (await r.json()) as T;
}
async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

export const api = {
  goals: () => get<{ ok: boolean; openSlug: string | null; goals: GoalMeta[] }>("/conductor/goals"),
  goal: (slug: string) => get<GoalDetail>("/conductor/goal?slug=" + encodeURIComponent(slug)),
  subtasks: () => get<{ ok: boolean; openSlug: string | null; subtasks: OpenSubtask[] }>("/conductor/subtasks"),
  stage: (dir: "advance" | "back") => post<{ ok?: boolean; error?: string }>("/conductor/stage", { dir }),
  reopen: (title: string) => post<{ ok?: boolean; kind?: string; error?: string }>("/conductor/goal", { title }),
  closeGoal: () => post<{ ok?: boolean; error?: string }>("/conductor/close", { sessionId: "web-ui" }),
  enqueue: (kind: "goal" | "subtask" | "integrate", args: Record<string, unknown>) =>
    post<{ ok?: boolean; id?: string; error?: string }>("/conductor/request", { kind, args }),
  request: (id: string) => get<{ ok: boolean; request?: CommandRequest; error?: string }>("/conductor/request?id=" + encodeURIComponent(id)),
};
