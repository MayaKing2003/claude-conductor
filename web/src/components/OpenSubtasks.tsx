import type { OpenSubtask } from "../types";

interface Props {
  subtasks: OpenSubtask[];
}

export function OpenSubtasks({ subtasks }: Props) {
  return (
    <section className="panel open-subtasks">
      <h2>Open subtasks {subtasks.length ? `(${subtasks.length})` : ""}</h2>
      {subtasks.length === 0 ? (
        <p className="muted">None being planned right now.</p>
      ) : (
        <ul>
          {subtasks.map((s) => (
            <li key={s.goalSlug + "/" + s.subtaskSlug}>
              <code>{s.subtaskSlug}</code> → {s.goalSlug}
              {s.open ? " (open goal)" : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
