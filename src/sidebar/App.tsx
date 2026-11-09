// The sidebar UI. All I/O is injected so it can be tested without a DB or tmux.
import { Box, Text, useInput } from "ink";
import { useCallback, useEffect, useState } from "react";
import { badge, type Row, type TaskRow } from "./model";

export interface SidebarProps {
  title: string;
  /** Load the current rows (called on mount and every `intervalMs`). */
  load: () => Row[];
  /** Session id of the agent currently in view, if any. */
  inView?: () => string | undefined;
  /** Enter on a task: bring it into view (starting a session if needed). Throws on failure. */
  open: (taskId: number) => void;
  intervalMs?: number;
  /** Bumped to force a repaint (e.g. after a terminal resize). */
  epoch?: number;
}

const isTask = (r: Row): r is TaskRow => r.kind === "task";

export function App({ title, load, inView, open, intervalMs = 500 }: SidebarProps) {
  const [rows, setRows] = useState<Row[]>(() => load());
  const [viewing, setViewing] = useState<string | undefined>(() => inView?.());
  const [selected, setSelected] = useState<number | undefined>(() => rows.find(isTask)?.task.id);
  const [message, setMessage] = useState<string>("");

  const refresh = useCallback(() => {
    try {
      const next = load();
      setRows(next);
      setViewing(inView?.());
      setSelected((cur) => {
        const tasks = next.filter(isTask);
        return tasks.some((t) => t.task.id === cur) ? cur : tasks[0]?.task.id;
      });
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
  }, [load, inView]);

  useEffect(() => {
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  useInput((input, key) => {
    const tasks = rows.filter(isTask);
    const i = tasks.findIndex((t) => t.task.id === selected);
    if (key.upArrow || input === "k") {
      setSelected(tasks[Math.max(0, i - 1)]?.task.id);
    } else if (key.downArrow || input === "j") {
      setSelected(tasks[Math.min(tasks.length - 1, i + 1)]?.task.id);
    } else if (key.return && selected !== undefined) {
      try {
        setMessage(`opening #${selected}…`);
        open(selected);
        setMessage("");
        refresh();
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err));
      }
    }
  });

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
      <Text dimColor>↑↓ move · ⏎ open/start</Text>
      {message && <Text color="yellow">{message}</Text>}
    </Box>
  );
}

function TaskLine({ row, selected, inView }: { row: TaskRow; selected: boolean; inView: boolean }) {
  const b = badge(row.status);
  return (
    <Box>
      <Text color={selected ? "cyan" : undefined}>{selected ? "›" : " "}</Text>
      <Box flexGrow={1} flexShrink={1} marginLeft={row.depth * 2} overflow="hidden">
        <Text wrap="truncate" bold={inView} inverse={selected}>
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
  );
}
