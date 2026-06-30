import { useState } from "react";
import type { SavedSubtask, Suggestion } from "../protocol.js";
import type { UiSubtask, ActivityEntry } from "../App.js";
import { SuggestedSubtasks } from "./SuggestedSubtasks.js";
import { ActivityBadge } from "./ActivityBadge.js";

interface Props {
  subtasks: UiSubtask[];
  savedSubtasks: SavedSubtask[];
  planSlugs: Set<string>;
  suggestions: Suggestion[];
  activity: Record<string, ActivityEntry>;
  now: number;
  ready: boolean;
  onNew: () => void;
  onClose: (id: string) => void;
  onIngest: (id: string) => void;
  onReopen: (slug: string) => void;
  onDelete: (slug: string) => void;
  onSavePlan: (id: string) => void;
  onMessage: (id: string, text: string) => void;
  onCancel: (id: string) => void;
  onAcceptSuggestion: (s: Suggestion) => void;
  onRejectSuggestion: (s: Suggestion) => void;
}

const STATUS_LABEL: Record<UiSubtask["status"], string> = {
  briefed: "briefing…",
  running: "exploring",
  idle: "ready",
  saving: "saving…",
  saved: "saved",
  closing: "closing…",
};

function SubtaskCard({
  s,
  activity,
  now,
  planSaved,
  onClose,
  onIngest,
  onSavePlan,
  onMessage,
  onCancel,
  onDelete,
}: {
  s: UiSubtask;
  activity?: ActivityEntry;
  now: number;
  planSaved: boolean;
  onClose: (id: string) => void;
  onIngest: (id: string) => void;
  onSavePlan: (id: string) => void;
  onMessage: (id: string, text: string) => void;
  onCancel: (id: string) => void;
  onDelete: (slug: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState("");
  const busy = s.status === "saving" || s.status === "closing";

  const sendMsg = () => {
    const text = draft.trim();
    if (!text) return;
    onMessage(s.id, text);
    setDraft("");
  };

  return (
    <li className={`subtask ${s.status}`}>
      <div className="subtask-top">
        <button className="subtask-toggle" onClick={() => setOpen(!open)} title={open ? "Collapse" : "Open"}>
          {open ? "▾" : "▸"} {s.title}
        </button>
        <span className="subtask-status">{STATUS_LABEL[s.status]}</span>
        <ActivityBadge activity={activity} now={now} onCancel={onCancel} />
        <button
          className="ghost small-btn"
          onClick={() => onIngest(s.id)}
          disabled={busy}
          title="Save findings and have the conductor fold them into the overall goal plan"
        >
          ↑ Send to conductor
        </button>
        <button className="ghost small-btn" onClick={() => onSavePlan(s.id)} disabled={busy}>
          {planSaved ? "✓ Plan" : "Save plan"}
        </button>
        <button className="close small-btn" onClick={() => onClose(s.id)} disabled={busy} title="Save & close">
          Close
        </button>
        <button
          className="ghost small-btn danger"
          onClick={() => {
            if (confirm(`Delete subtask "${s.title}"? This discards it without saving.`)) onDelete(s.slug);
          }}
          title="Delete (no save)"
        >
          Delete
        </button>
      </div>
      <div className="subtask-file">{s.slug}.md</div>
      {open && (
        <>
          {s.log && <pre className="subtask-log">{s.log}</pre>}
          <div className="chat subtask-chat">
            <input
              value={draft}
              placeholder="Message this explorer…"
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendMsg()}
            />
            <button onClick={sendMsg} disabled={busy || !draft.trim()}>
              Send
            </button>
          </div>
        </>
      )}
    </li>
  );
}

export function RunningSubtasks({
  subtasks,
  savedSubtasks,
  planSlugs,
  suggestions,
  activity,
  now,
  ready,
  onNew,
  onClose,
  onIngest,
  onReopen,
  onDelete,
  onSavePlan,
  onMessage,
  onCancel,
  onAcceptSuggestion,
  onRejectSuggestion,
}: Props) {
  const activeSlugs = new Set(subtasks.map((s) => s.slug));
  const reopenable = savedSubtasks.filter((s) => !activeSlugs.has(s.slug));

  return (
    <section className="panel subtasks">
      <div className="subtasks-head">
        <h2>Subtasks</h2>
        <button
          onClick={onNew}
          disabled={!ready}
          title={ready ? "" : "Wait for the conductor to finish its initial exploration"}
        >
          + New subtask
        </button>
      </div>
      {!ready && <p className="muted small">The conductor is exploring the goal — you can add subtasks once it's done.</p>}

      <SuggestedSubtasks suggestions={suggestions} onAccept={onAcceptSuggestion} onReject={onRejectSuggestion} />

      {subtasks.length === 0 ? (
        <p className="muted">
          No subtasks running. Click <strong>+ New subtask</strong> — the conductor writes a brief from its context,
          then a read-only explorer investigates it.
        </p>
      ) : (
        <ul className="subtask-list">
          {subtasks.map((s) => (
            <SubtaskCard
              key={s.id}
              s={s}
              activity={activity[s.id]}
              now={now}
              planSaved={planSlugs.has(s.slug)}
              onClose={onClose}
              onIngest={onIngest}
              onSavePlan={onSavePlan}
              onMessage={onMessage}
              onCancel={onCancel}
              onDelete={onDelete}
            />
          ))}
        </ul>
      )}

      {reopenable.length > 0 && (
        <div className="saved-subtasks">
          <h3>Saved subtasks</h3>
          <ul className="saved-list">
            {reopenable.map((s) => (
              <li key={s.slug}>
                <span>{s.title}</span>
                <span className="saved-actions">
                  <button className="ghost small-btn" onClick={() => onReopen(s.slug)}>
                    Open
                  </button>
                  <button
                    className="ghost small-btn danger"
                    onClick={() => {
                      if (confirm(`Delete saved subtask "${s.title}"?`)) onDelete(s.slug);
                    }}
                  >
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
