// The sidebar UI. All I/O is injected so it can be tested without a DB or tmux.
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import { HISTORY_SYMBOL, type HistoryEntry } from "../core/history";
import { badge, type Row, type RowFilter, type TaskRow } from "./model";

export interface SidebarProps {
  title: string;
  /** Load the current rows (called on mount and every `intervalMs`). */
  load: (filter: RowFilter) => Row[];
  /** Session id of the agent currently in view, if any. */
  inView?: () => string | undefined;
  /** Enter on a task: bring it into view (starting a session if needed). Throws on failure. */
  open: (taskId: number) => void;
  /** A task's history (it and its subtasks), oldest first. Enables the `h` key. */
  history?: (taskId: number) => HistoryEntry[];
  intervalMs?: number;
  /** Bumped to force a repaint (e.g. after a terminal resize). */
  epoch?: number;
}

type View = { kind: "list" } | { kind: "history"; taskId: number; offset: number };

const isTask = (r: Row): r is TaskRow => r.kind === "task";
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function App({ title, load, inView, open, history, intervalMs = 500 }: SidebarProps) {
  const [all, setAll] = useState(false);
  const allRef = useRef(all);
  const [rows, setRows] = useState<Row[]>(() => load({ all: false }));
  const [viewing, setViewing] = useState<string | undefined>(() => inView?.());
  const [selected, setSelected] = useState<number | undefined>(() => rows.find(isTask)?.task.id);
  const [message, setMessage] = useState<string>("");
  const [view, setView] = useState<View>({ kind: "list" });
  const [entries, setEntries] = useState<HistoryEntry[]>([]);

  const refresh = useCallback(() => {
    try {
      const next = load({ all: allRef.current });
      setRows(next);
      setViewing(inView?.());
      setSelected((cur) => {
        const tasks = next.filter(isTask);
        return tasks.some((t) => t.task.id === cur) ? cur : tasks[0]?.task.id;
      });
    } catch (err) {
      setMessage(errText(err));
    }
  }, [load, inView]);

  useEffect(() => {
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  // While the history view is open, keep it current too.
  const historyTask = view.kind === "history" ? view.taskId : undefined;
  useEffect(() => {
    if (historyTask === undefined || !history) return;
    const reload = () => {
      try {
        setEntries(history(historyTask));
      } catch (err) {
        setMessage(errText(err));
      }
    };
    reload();
    const timer = setInterval(reload, intervalMs * 4);
    return () => clearInterval(timer);
  }, [historyTask, history, intervalMs]);

  useInput((input, key) => {
    if (view.kind === "history") {
      if (input === "h" || key.escape || input === "q") setView({ kind: "list" });
      else if (key.upArrow || input === "k") {
        setView({ ...view, offset: Math.max(0, view.offset - 1) });
      } else if (key.downArrow || input === "j") {
        setView({ ...view, offset: Math.min(Math.max(0, entries.length - 1), view.offset + 1) });
      }
      return;
    }
    const tasks = rows.filter(isTask);
    const i = tasks.findIndex((t) => t.task.id === selected);
    if (key.upArrow || input === "k") {
      setSelected(tasks[Math.max(0, i - 1)]?.task.id);
    } else if (key.downArrow || input === "j") {
      setSelected(tasks[Math.min(tasks.length - 1, i + 1)]?.task.id);
    } else if (input === "a") {
      allRef.current = !allRef.current;
      setAll(allRef.current);
      refresh();
    } else if (input === "h" && history && selected !== undefined) {
      setEntries([]);
      setView({ kind: "history", taskId: selected, offset: 0 });
    } else if (key.return && selected !== undefined) {
      try {
        setMessage(`opening #${selected}…`);
        open(selected);
        setMessage("");
        refresh();
      } catch (err) {
        setMessage(errText(err));
      }
    }
  });

  if (view.kind === "history") {
    const task = rows.find((r): r is TaskRow => isTask(r) && r.task.id === view.taskId);
    const height = Math.max(5, (process.stdout.rows || 30) - 6);
    return (
      <HistoryView
        title={task ? `#${task.task.id} ${task.task.title}` : `#${view.taskId}`}
        entries={entries}
        offset={view.offset}
        height={height}
        message={message}
      />
    );
  }

  const waiting = rows.filter((r) => isTask(r) && r.status === "waiting").length;

  return (
    <Box flexDirection="column">
      <Text bold>{title}</Text>
      {waiting > 0 ? <Text color="red">{waiting} need you</Text> : <Text> </Text>}
      {rows.length === 0 && <Text dimColor>No goals yet. Run: tam goal add "…"</Text>}
      {rows.map((r) =>
        r.kind === "goal" ? (
          <Text key={r.key} bold wrap="truncate">
            {r.title}
          </Text>
        ) : (
          <TaskLine
            key={r.key}
            row={r}
            selected={r.task.id === selected}
            inView={r.sessionId !== null && r.sessionId === viewing}
          />
        ),
      )}
      <Text> </Text>
      <Text dimColor>
        ↑↓ move · ⏎ open{history ? " · h history" : ""} · a {all ? "active only" : "show all"}
      </Text>
      {message && <Text color="yellow">{message}</Text>}
    </Box>
  );
}

function TaskLine({ row, selected, inView }: { row: TaskRow; selected: boolean; inView: boolean }) {
  const b = badge(row.status, row.task.lifecycle);
  const inactive = row.task.lifecycle !== "open";
  return (
    <Box flexDirection="column">
      <Box>
        <Text color={selected ? "cyan" : undefined}>{selected ? "›" : " "}</Text>
        <Box flexGrow={1} flexShrink={1} marginLeft={row.depth * 2} overflow="hidden">
          <Text wrap="truncate" bold={inView} inverse={selected} dimColor={inactive && !selected}>
            #{row.task.id} {row.task.title}
          </Text>
        </Box>
        {/* the badge never shrinks or wraps; the title gives way */}
        <Box flexShrink={0} marginLeft={1}>
          <Text color={b.color} wrap="truncate">
            {b.text}
          </Text>
        </Box>
      </Box>
      {row.nextStep && !inactive && (
        <Box marginLeft={row.depth * 2 + 3}>
          <Text dimColor wrap="truncate">
            → {row.nextStep}
          </Text>
        </Box>
      )}
    </Box>
  );
}

const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** A task's history, newest first, with a date line whenever the day changes. */
function HistoryView({
  title,
  entries,
  offset,
  height,
  message,
}: {
  title: string;
  entries: HistoryEntry[];
  offset: number;
  height: number;
  message: string;
}) {
  const newest = [...entries].reverse().slice(offset);
  const lines: { key: string; el: React.ReactNode }[] = [];
  let lastDay = "";
  for (const [i, e] of newest.entries()) {
    if (lines.length >= height) break;
    const d = day(e.at);
    if (d !== lastDay) {
      lastDay = d;
      lines.push({
        key: `d${i}`,
        el: (
          <Text dimColor bold>
            {d}
          </Text>
        ),
      });
    }
    lines.push({
      key: `e${i}`,
      el: (
        <Text wrap="truncate">
          <Text dimColor>{clock(e.at)} </Text>
          {"  ".repeat(e.depth)}
          {HISTORY_SYMBOL[e.kind]} <Text dimColor>#{e.taskId}</Text> {e.text}
        </Text>
      ),
    });
  }
  return (
    <Box flexDirection="column">
      <Text bold wrap="truncate">
        History · {title}
      </Text>
      <Text> </Text>
      {entries.length === 0 && <Text dimColor>Nothing yet.</Text>}
      {lines.slice(0, height).map((l) => (
        <Box key={l.key}>{l.el}</Box>
      ))}
      <Text> </Text>
      <Text dimColor>↑↓ scroll · h back</Text>
      {message && <Text color="yellow">{message}</Text>}
    </Box>
  );
}
