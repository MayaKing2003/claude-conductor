// `tandem why`: search every task's record (decisions, blockers, notes, completed work,
// next steps, subtask handoffs) for words or a file path.
import type { Db } from "./db";
import { TamError } from "./errors";

export type RecordSection = "decision" | "blocker" | "note" | "completed" | "next" | "handoff";

export interface RecordHit {
  taskId: number;
  taskTitle: string;
  section: RecordSection;
  text: string;
  createdAt: string;
}

/** Each word (or a path like src/auth.ts, which FTS splits into words) as a quoted phrase. */
export function ftsQuery(terms: string[]): string {
  const phrases = terms
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => `"${t.replace(/"/g, '""')}"`);
  if (phrases.length === 0) {
    throw new TamError("INVALID_INPUT", "nothing to search for", "e.g. tandem why src/auth.ts");
  }
  return phrases.join(" AND ");
}

// Why-questions are usually answered by decisions, then blockers and notes.
const SECTION_WEIGHT = `CASE f.section WHEN 'decision' THEN 0 WHEN 'blocker' THEN 1 WHEN 'note' THEN 2
  WHEN 'handoff' THEN 3 WHEN 'completed' THEN 4 ELSE 5 END`;

export function searchRecord(db: Db, terms: string[], limit = 20): RecordHit[] {
  const rows = db
    .prepare(
      `SELECT f.task_id, t.title, f.section, f.text, f.created_at
       FROM record_fts f JOIN tasks t ON t.id = f.task_id
       WHERE record_fts MATCH ?
       ORDER BY ${SECTION_WEIGHT}, bm25(record_fts), f.created_at DESC
       LIMIT ?`,
    )
    .all(ftsQuery(terms), limit) as {
    task_id: number;
    title: string;
    section: RecordSection;
    text: string;
    created_at: string;
  }[];
  return rows.map((r) => ({
    taskId: r.task_id,
    taskTitle: r.title,
    section: r.section,
    text: r.text,
    createdAt: r.created_at,
  }));
}
