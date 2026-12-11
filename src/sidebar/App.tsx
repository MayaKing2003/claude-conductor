// The sidebar UI. All I/O is injected so it can be tested without a DB or tmux.
import { Box, type DOMElement, measureElement, Text, useInput, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatDuration,
  HISTORY_SYMBOL,
  type HistoryEntry,
  type HistoryKind,
} from "../core/history";
import type { Step } from "../core/steps";
import { badge, type GoalRow, inboxQueue, type Row, type RowFilter, type TaskRow } from "./model";
import { SettingsPanel, type SettingsProps } from "./Settings";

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
  /** Rows available; when set, the detail card and key bar sit at the bottom. */
  height?: number;
  /** `c` / `C`: create a task (or subtask); returns its id. Enables those keys. */
  create?: (input: CreateInput) => number;
  /** What happened on a task since the user last looked, oldest first (Detail shows it). */
  catchUp?: (taskId: number) => HistoryEntry[];
  /** Called when another task starts needing the user (the sidebar rings the bell). */
  bell?: () => void;
  /** `tab` / `→`: move keyboard focus to the agent pane; false if there is none. */
  focusAgent?: () => boolean;
  /** `x`: stop the task's running agent (after a y/n). Throws on failure. */
  stop?: (taskId: number) => void;
  /** `q` / ctrl+c: leave the workspace; the agents keep running. */
  detach?: () => void;
  /** Skills that can run as a step (enabled ones), for the `s` picker. */
  skills?: () => SkillChoice[];
  /** `s`: run a skill on the task (step mode). Throws if it can't run now. */
  runStep?: (taskId: number, skill: string) => void;
  /** `f`: start the default flow on a task (after a y/n), or resume a paused one. */
  flow?: {
    skills: () => string[];
    start: (taskId: number) => void;
    resume: (taskId: number) => void;
  };
  /** `,` or a click on ⚙: the settings panel. */
  settings?: Omit<SettingsProps, "close" | "height">;
  /** Subscribe to mouse clicks (column, row, 1-based); returns an unsubscribe. */
  clicks?: (onClick: (col: number, row: number) => void) => () => void;
}

export interface SkillChoice {
  name: string;
  summary: string;
}

type View =
  | { kind: "list" }
  | { kind: "history"; taskId: number; offset: number }
  | { kind: "settings" };

const isTask = (r: Row): r is TaskRow => r.kind === "task";

/**
 * How far a keypress moves the selection. Keys that arrive together (a burst from key
 * repeat or tmux send-keys) come in as one input like "jjj", so count every j and k.
 */
export function moveBy(
  input: string,
  key: { upArrow?: boolean; downArrow?: boolean; ctrl?: boolean },
): number {
  if (key.upArrow || (key.ctrl && input === "p")) return -1;
  if (key.downArrow || (key.ctrl && input === "n")) return 1;
  if (key.ctrl) return 0;
  if (!/^[jk]+$/.test(input)) return 0;
  let n = 0;
  for (const c of input) n += c === "j" ? 1 : -1;
  return n;
}

/** Lines a row takes in the list (goal headers have a blank line above them). */
const rowHeight = (r: Row) =>
  r.kind === "goal" ? 2 : 1 + (r.nextStep && r.task.lifecycle === "open" ? 1 : 0);

/**
 * First row to draw so the selected row fits in `space` lines: keep the previous top if
 * possible, scroll up to the selection (and its goal header), or down until it fits.
 */
export function scrollTop(
  rows: Row[],
  selectedIdx: number,
  prevTop: number,
  space: number,
): number {
  if (selectedIdx < 0) return 0;
  let top = Math.min(prevTop, selectedIdx);
  if (selectedIdx < prevTop && top > 0 && rows[top - 1]?.kind === "goal") top--;
  const used = (t: number) => rows.slice(t, selectedIdx + 1).reduce((n, r) => n + rowHeight(r), 0);
  while (top < selectedIdx && used(top) > space) top++;
  return top;
}
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One table drives key dispatch, the footer and the `?` help, so they can't drift apart. */
export const KEYMAP: { keys: string; footer?: string; help: string }[] = [
  // help text fits one sidebar line (26 columns)
  { keys: "⏎", footer: "open", help: "open / continue its agent" },
  { keys: "tab →", help: "go to the agent pane" },
  { keys: "^q", help: "(in agent) back to here" },
  { keys: "n", footer: "next", help: "next: needs you, then news" },
  { keys: "/", footer: "find", help: "filter by title or #id" },
  { keys: "c", footer: "new", help: "new task (same goal)" },
  { keys: "C", help: "new subtask of selected" },
  { keys: "s", footer: "skill", help: "run a skill (step mode)" },
  { keys: "f", help: "run the flow / resume it" },
  { keys: "x", help: "stop its agent" },
  { keys: "h", help: "history" },
  { keys: "a", help: "show done/archived too" },
  { keys: "r", help: "refresh now" },
  { keys: "↑↓ j k", help: "move (also ^n ^p)" },
  { keys: "pgup dn", help: "page up / down" },
  { keys: "g G", help: "first / last (home end)" },
  { keys: "esc", help: "cancel · clear · back" },
  { keys: "q", help: "leave (agents keep going)" },
  { keys: ",", help: "⚙ settings and commands" },
  { keys: "?", footer: "keys", help: "this help" },
];

/** Which KEYMAP entries work, given the features the sidebar was handed. */
function keyEnabled(keys: string, p: Partial<SidebarProps>): boolean {
  if (keys === "h") return Boolean(p.history);
  if (keys === "c" || keys === "C") return Boolean(p.create);
  if (keys === "tab →" || keys === "^q") return Boolean(p.focusAgent);
  if (keys === "x") return Boolean(p.stop);
  if (keys === "s") return Boolean(p.runStep && p.skills);
  if (keys === "f") return Boolean(p.flow);
  if (keys === "q") return Boolean(p.detach);
  if (keys === ",") return Boolean(p.settings);
  return true;
}

/** Text-field editing shared by the filter and new-task inputs: ctrl+u clears, ctrl+w drops a word. */
export function editText(text: string, input: string, key: { ctrl?: boolean }): string | undefined {
  if (!key.ctrl) return undefined;
  if (input === "u") return "";
  if (input === "w") return text.replace(/\S*\s*$/, "");
  return undefined;
}

export interface CreateInput {
  title: string;
  goalId: number;
  parentTaskId?: number;
}

/** Rows whose task matches `query` (title words or #id), with the goals that hold them. */
export function filterRows(rows: Row[], query: string): Row[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  const matches = (r: TaskRow) =>
    q.startsWith("#")
      ? String(r.task.id) === q.slice(1)
      : `${r.task.id} ${r.task.title}`.toLowerCase().includes(q);
  const out: Row[] = [];
  let goal: Row | undefined;
  for (const r of rows) {
    if (r.kind === "goal") goal = r;
    else if (matches(r)) {
      if (goal && !out.includes(goal)) out.push(goal);
      out.push(r);
    }
  }
  return out;
}

/** Tasks waiting on the user, longest-waiting first. */
export function waitingQueue(rows: Row[]): TaskRow[] {
  return rows
    .filter((r): r is TaskRow => isTask(r) && r.status === "waiting")
    .sort((a, b) => (a.statusSince ?? "").localeCompare(b.statusSince ?? ""));
}

type Mode =
  | { kind: "normal" }
  | { kind: "filter" }
  | { kind: "create"; parentTaskId?: number }
  | { kind: "confirm-stop"; taskId: number }
  | { kind: "pick-skill"; taskId: number; skills: SkillChoice[]; more: number }
  | { kind: "confirm-flow"; taskId: number; skills: string[] };

export function App({
  title,
  load,
  inView,
  open,
  history,
  catchUp,
  create,
  bell,
  focusAgent,
  stop,
  detach,
  skills,
  runStep,
  flow,
  settings,
  clicks,
  intervalMs = 500,
  height,
}: SidebarProps) {
  const [all, setAll] = useState(false);
  const allRef = useRef(all);
  const [rows, setRows] = useState<Row[]>(() => load({ all: false }));
  const [viewing, setViewing] = useState<string | undefined>(() => inView?.());
  const [selected, setSelectedState] = useState<number | undefined>(
    () => rows.find(isTask)?.task.id,
  );
  // Mirrored in a ref so keys handled before the next render (a fast "jj⏎") act on the
  // selection they just made, not the one from the last render.
  const selectedRef = useRef(selected);
  const setSelected = useCallback(
    (next: number | undefined | ((cur: number | undefined) => number | undefined)) => {
      selectedRef.current = typeof next === "function" ? next(selectedRef.current) : next;
      setSelectedState(selectedRef.current);
    },
    [],
  );
  const [message, setMessage] = useState<string>("");
  const [view, setView] = useState<View>({ kind: "list" });
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [mode, setMode] = useState<Mode>({ kind: "normal" });
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const { stdout } = useStdout();
  // A click on ⚙ (the header's top-right corner) closes settings, or opens it from the
  // plain list; not over help, history, a prompt, or a half-typed title. Read through a
  // ref so the click handler stays subscribed (no gap where a click is lost).
  const gearRef = useRef({ open: false, canOpen: true });
  gearRef.current = {
    open: view.kind === "settings",
    canOpen: mode.kind === "normal" && view.kind === "list" && !showHelp,
  };
  useEffect(() => {
    if (!clicks || !settings) return;
    return clicks((col, row) => {
      if (row > 3 || col < ((stdout as { columns?: number }).columns || 38) - 3) return;
      const { open, canOpen } = gearRef.current;
      if (open) setView({ kind: "list" });
      else if (canOpen) setView({ kind: "settings" });
    });
  }, [clicks, settings, stdout]);
  // The list scrolls: measure the space it gets, and draw from `topRef` down.
  const listRef = useRef<DOMElement>(null);
  const [listSpace, setListSpace] = useState(Number.POSITIVE_INFINITY);
  const topRef = useRef(0);
  useEffect(() => {
    // Only a fixed-height sidebar has a bound: without `height` the list is as tall as what
    // it draws, so measuring it would feed back and never let a scrolled list grow again.
    if (height === undefined || !listRef.current) return;
    const h = measureElement(listRef.current).height;
    if (h > 0 && h !== listSpace) setListSpace(h);
  });

  const visible = filterRows(rows, query);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // News for the selected task, recomputed only when its unseen count changes.
  const selectedUnseen = rows.find(
    (r): r is TaskRow => isTask(r) && r.task.id === selected,
  )?.unseen;
  const news = useMemo(
    () =>
      catchUp && selected !== undefined && selectedUnseen
        ? catchUp(selected)
        : ([] as HistoryEntry[]),
    [catchUp, selected, selectedUnseen],
  );

  const refresh = useCallback(() => {
    try {
      const next = load({ all: allRef.current });
      setRows(next); // same array when nothing changed: React skips the render
      setViewing(inView?.());
      setSelected((cur) => {
        const tasks = next.filter(isTask);
        return tasks.some((t) => t.task.id === cur) ? cur : tasks[0]?.task.id;
      });
    } catch (err) {
      setMessage(errText(err));
    }
  }, [load, inView, setSelected]);

  useEffect(() => {
    const timer = setInterval(refresh, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  // Ring the terminal bell when another task starts needing you; tmux flags the window.
  const waitingCount = rows.filter((r) => isTask(r) && r.status === "waiting").length;
  const prevWaiting = useRef(waitingCount);
  useEffect(() => {
    if (waitingCount > prevWaiting.current) bell?.();
    prevWaiting.current = waitingCount;
  }, [waitingCount, bell]);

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

  const selectTask = (pick: (tasks: TaskRow[], i: number) => TaskRow | undefined) => {
    const tasks = visibleRef.current.filter(isTask);
    setSelected((cur) => {
      const found = pick(
        tasks,
        tasks.findIndex((t) => t.task.id === cur),
      );
      return found ? found.task.id : cur;
    });
  };

  const submitCreate = (m: Extract<Mode, { kind: "create" }>) => {
    const text = draft.trim();
    setMode({ kind: "normal" });
    setDraft("");
    if (!text || !create) return;
    const sel = rows.find((r): r is TaskRow => isTask(r) && r.task.id === selectedRef.current);
    const goalId = sel?.task.goalId ?? rows.find((r) => r.kind === "goal")?.goalId;
    if (goalId === undefined) {
      setMessage('no goal yet: run tandem goal new "…"');
      return;
    }
    try {
      const id = create({ title: text, goalId, parentTaskId: m.parentTaskId });
      setQuery("");
      refresh();
      setSelected(id);
      setMessage(`created #${id} · ⏎ to start it`);
    } catch (err) {
      setMessage(errText(err));
    }
  };

  useInput((input, key) => {
    if (view.kind === "settings") return; // the panel handles its own keys
    if (mode.kind === "pick-skill") {
      const n = Number(input);
      const choice = Number.isInteger(n) && n >= 1 ? mode.skills[n - 1] : undefined;
      if (!choice) {
        if (key.escape || input === "q" || (key.ctrl && input === "c")) setMode({ kind: "normal" });
        return;
      }
      setMode({ kind: "normal" });
      try {
        runStep?.(mode.taskId, choice.name);
        setMessage(`sending ${choice.name} to #${mode.taskId}…`);
        refresh();
      } catch (err) {
        setMessage(errText(err));
      }
      return;
    }
    if (mode.kind === "confirm-flow") {
      setMode({ kind: "normal" });
      if (input !== "y" && input !== "Y") return;
      try {
        flow?.start(mode.taskId);
        setMessage(`starting the flow on #${mode.taskId}…`);
        refresh();
      } catch (err) {
        setMessage(errText(err));
      }
      return;
    }
    if (mode.kind === "confirm-stop") {
      setMode({ kind: "normal" });
      if (input !== "y" && input !== "Y") {
        setMessage("kept it running");
        return;
      }
      try {
        stop?.(mode.taskId);
        setMessage(`stopped #${mode.taskId}'s agent · ⏎ starts it again`);
        refresh();
      } catch (err) {
        setMessage(errText(err));
      }
      return;
    }
    // Text entry (filter / new task title) takes every printable key.
    if (mode.kind !== "normal") {
      const setText = mode.kind === "filter" ? setQuery : setDraft;
      const edited = editText(mode.kind === "filter" ? query : draft, input, key);
      if (edited !== undefined) {
        setText(edited);
      } else if (key.escape || (key.ctrl && input === "c")) {
        if (mode.kind === "filter") setQuery("");
        else setDraft("");
        setMode({ kind: "normal" });
      } else if (key.return) {
        if (mode.kind === "create") submitCreate(mode);
        else setMode({ kind: "normal" });
      } else if (key.backspace || key.delete) {
        setText((t) => t.slice(0, -1));
      } else if (mode.kind === "filter" && (key.upArrow || key.downArrow)) {
        const step = key.upArrow ? -1 : 1;
        selectTask((ts, i) => ts[Math.min(ts.length - 1, Math.max(0, i + step))]);
      } else if (input && !key.ctrl && !key.meta) {
        setText((t) => t + input);
        if (mode.kind === "filter") {
          // keep a visible task selected as the filter narrows
          const next = filterRows(rows, query + input).filter(isTask);
          if (!next.some((t) => t.task.id === selectedRef.current)) setSelected(next[0]?.task.id);
        }
      }
      return;
    }
    if (showHelp) {
      setShowHelp(false); // any key closes help
      return;
    }
    const page = Number.isFinite(listSpace) ? Math.max(3, Math.floor(listSpace / 2)) : 10;
    const step = key.pageUp ? -page : key.pageDown ? page : moveBy(input, key);
    const first = input === "g" || key.home;
    const last = input === "G" || key.end;
    if (view.kind === "history") {
      if (
        input === "h" ||
        input === "q" ||
        key.escape ||
        key.leftArrow ||
        (key.ctrl && input === "c")
      )
        setView({ kind: "list" });
      else if (step !== 0 || first || last) {
        // functional updates: several keys can be handled before React re-renders
        const end = Math.max(0, entries.length - 1);
        setView((v) => {
          if (v.kind !== "history") return v;
          const offset = first ? 0 : last ? end : v.offset + step;
          return { ...v, offset: Math.min(end, Math.max(0, offset)) };
        });
      }
      return;
    }
    if (step !== 0) {
      selectTask((ts, i) => ts[Math.min(ts.length - 1, Math.max(0, i + step))]);
    } else if (first) {
      selectTask((ts) => ts[0]);
    } else if (last) {
      selectTask((ts) => ts.at(-1));
    } else if ((input === "q" || (key.ctrl && input === "c")) && detach) {
      try {
        detach();
      } catch (err) {
        setMessage(errText(err));
      }
    } else if ((key.tab || key.rightArrow) && focusAgent) {
      try {
        if (!focusAgent()) setMessage("no agent in view · ⏎ opens one");
      } catch (err) {
        setMessage(errText(err));
      }
    } else if (input === "s" && runStep && skills && selectedRef.current !== undefined) {
      try {
        const all = skills();
        if (all.length === 0) setMessage("no skills turned on: tandem skills");
        else
          setMode({
            kind: "pick-skill",
            taskId: selectedRef.current,
            skills: all.slice(0, 9), // one key each
            more: Math.max(0, all.length - 9),
          });
      } catch (err) {
        setMessage(errText(err));
      }
    } else if (input === "f" && flow && selectedRef.current !== undefined) {
      const id = selectedRef.current;
      const row = rows.find((r): r is TaskRow => isTask(r) && r.task.id === id);
      const st = row?.flow?.status;
      try {
        if (st === "paused" || st === "blocked") {
          flow.resume(id);
          setMessage(`resuming #${id}'s flow…`);
        } else if (st === "running" || st === "queued") {
          setMessage(`#${id}'s flow is running · tandem flow stop ${id}`);
        } else {
          setMode({ kind: "confirm-flow", taskId: id, skills: flow.skills() });
        }
      } catch (err) {
        setMessage(errText(err));
      }
    } else if (input === "x" && stop && selectedRef.current !== undefined) {
      const id = selectedRef.current;
      const row = rows.find((r): r is TaskRow => isTask(r) && r.task.id === id);
      if (row?.sessionId) setMode({ kind: "confirm-stop", taskId: id });
      else setMessage(`#${id} has no running agent`);
    } else if (input === "r") {
      refresh();
      setMessage("");
    } else if (input === "n") {
      const queue = inboxQueue(visibleRef.current).map((i) => i.row);
      if (queue.length === 0) setMessage("nothing needs you right now");
      else {
        // longest-waiting first, then failed checks, then news; pressing again moves on
        const at = queue.findIndex((t) => t.task.id === selectedRef.current);
        setSelected(queue[(at + 1) % queue.length]?.task.id);
        setMessage("");
      }
    } else if (input === "/") {
      setMode({ kind: "filter" });
    } else if ((input === "c" || input === "C") && create) {
      if (input === "C" && selectedRef.current === undefined) return;
      setDraft("");
      setMode({ kind: "create", parentTaskId: input === "C" ? selectedRef.current : undefined });
    } else if (input === "?") {
      setShowHelp(true);
    } else if (input === "," && settings) {
      setView({ kind: "settings" });
    } else if (key.escape && query) {
      setQuery("");
    } else if (input === "a") {
      allRef.current = !allRef.current;
      setAll(allRef.current);
      refresh();
    } else if (input === "h" && history && selectedRef.current !== undefined) {
      setEntries([]);
      setView({ kind: "history", taskId: selectedRef.current, offset: 0 });
    } else if (key.return && selectedRef.current !== undefined) {
      const id = selectedRef.current;
      try {
        setMessage(`opening #${id}…`);
        open(id);
        setMessage(focusAgent ? "ctrl+q in the agent → back here" : "");
        refresh();
      } catch (err) {
        setMessage(errText(err));
      }
    }
  });

  if (showHelp) {
    return (
      <Box flexDirection="column" height={height}>
        <Card accent="cyan">
          <Text bold color="cyan">
            Keys
          </Text>
          {KEYMAP.filter((k) =>
            keyEnabled(k.keys, {
              history,
              create,
              focusAgent,
              stop,
              detach,
              skills,
              runStep,
              flow,
              settings,
            }),
          ).map((k) => (
            <Box key={k.keys}>
              <Box width={8} flexShrink={0}>
                <Text color="cyan" bold>
                  {k.keys}
                </Text>
              </Box>
              <Text wrap="wrap">{k.help}</Text>
            </Box>
          ))}
        </Card>
        <Text dimColor> any key to close</Text>
      </Box>
    );
  }

  if (view.kind === "settings" && settings) {
    return (
      <SettingsPanel {...settings} height={height ?? 30} close={() => setView({ kind: "list" })} />
    );
  }

  if (view.kind === "history") {
    const task = rows.find((r): r is TaskRow => isTask(r) && r.task.id === view.taskId);
    return (
      <Box flexDirection="column" height={height}>
        <Card accent="magenta">
          <Text bold color="magenta">
            History
          </Text>
          <Text wrap="truncate">
            {task ? `#${task.task.id} ${task.task.title}` : `#${view.taskId}`}
          </Text>
        </Card>
        <HistoryList entries={entries} offset={view.offset} max={Math.max(5, (height ?? 30) - 8)} />
        <KeyBar
          keys={[
            ["↑↓", "scroll"],
            ["esc", "back"],
          ]}
        />
        {message && <Text color="yellow">{message}</Text>}
      </Box>
    );
  }

  const tasks = rows.filter(isTask);
  const count = (s: TaskRow["status"]) => tasks.filter((t) => t.status === s).length;
  const queue = waitingQueue(rows);
  const oldest = queue[0]?.statusSince ?? null;
  const current = visible.find((r): r is TaskRow => isTask(r) && r.task.id === selected);
  const selectedIdx = visible.findIndex((r) => isTask(r) && r.task.id === selected);
  const top = scrollTop(visible, selectedIdx, topRef.current, listSpace);
  topRef.current = top;
  const inbox = inboxQueue(rows).length;
  const footer = KEYMAP.filter((k) => k.footer)
    .filter((k) =>
      k.keys === "n"
        ? inbox > 0
        : k.keys === "c"
          ? Boolean(create)
          : k.keys === "s"
            ? Boolean(runStep && skills)
            : true,
    )
    .map((k): [string, string] => [k.keys, k.footer as string]);

  return (
    <Box flexDirection="column" height={height}>
      <Header
        title={title}
        filter={all ? "all tasks" : "active"}
        waiting={queue.length}
        oldestWait={oldest ? ago(oldest) : null}
        working={count("working") + count("starting")}
        idle={count("idle")}
        gear={Boolean(settings)}
      />
      {(mode.kind === "filter" || query) && (
        <Box paddingX={1} flexShrink={0}>
          <Text color="cyan">/ </Text>
          <Text>{query}</Text>
          {mode.kind === "filter" && <Text color="cyan">▏</Text>}
          {mode.kind !== "filter" && <Text dimColor> (esc clears)</Text>}
        </Box>
      )}
      <Box ref={listRef} flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
        {rows.length === 0 && (
          <Box flexDirection="column" paddingX={1}>
            <Text dimColor>No goals yet. In a shell:</Text>
            <Text color="cyan">tandem goal new "…"</Text>
            <Text color="cyan">tandem new "…"</Text>
          </Box>
        )}
        {rows.length > 0 && visible.length === 0 && (
          <Box paddingX={1} marginTop={1}>
            <Text dimColor>No task matches "{query}".</Text>
          </Box>
        )}
        {visible
          .slice(top)
          .map((r) =>
            r.kind === "goal" ? (
              <GoalLine key={r.key} row={r} />
            ) : (
              <TaskLine
                key={r.key}
                row={r}
                selected={r.task.id === selected}
                inView={r.sessionId !== null && r.sessionId === viewing}
              />
            ),
          )}
      </Box>
      {mode.kind === "confirm-stop" ? (
        <Card accent="red">
          <Text bold color="red" wrap="truncate">
            Stop #{mode.taskId}'s agent?
          </Text>
          <Text dimColor wrap="wrap">
            Its record is kept; ⏎ starts it again.
          </Text>
          <Text>
            <Text color="red" bold>
              y
            </Text>{" "}
            stop · any other key keeps it
          </Text>
        </Card>
      ) : mode.kind === "confirm-flow" ? (
        <Card accent="blue">
          <Text bold color="blue" wrap="truncate">
            Run the flow on #{mode.taskId}?
          </Text>
          <Text wrap="wrap">{mode.skills.join(" → ")}</Text>
          <Text dimColor wrap="wrap">
            Each step starts when the last one is done; typing to the agent pauses it.
          </Text>
          <Text>
            <Text color="blue" bold>
              y
            </Text>{" "}
            run · any other key cancels
          </Text>
        </Card>
      ) : mode.kind === "pick-skill" ? (
        <Card accent="blue">
          <Text bold color="blue" wrap="truncate">
            Run a skill on #{mode.taskId}
          </Text>
          {mode.skills.map((sk, i) => (
            <Text key={sk.name} wrap="truncate">
              <Text color="blue" bold>
                {i + 1}
              </Text>{" "}
              {sk.name} <Text dimColor>{sk.summary}</Text>
            </Text>
          ))}
          {mode.more > 0 ? (
            <Text dimColor wrap="truncate">
              +{mode.more} more: tandem step {mode.taskId} {"<skill>"}
            </Text>
          ) : null}
          <Text dimColor>number to run · esc cancel</Text>
        </Card>
      ) : mode.kind === "create" ? (
        <Card accent="green">
          <Text bold color="green" wrap="truncate">
            {mode.parentTaskId ? `New subtask of #${mode.parentTaskId}` : "New task"}
          </Text>
          <Box>
            <Text wrap="truncate">{draft}</Text>
            <Text color="green">▏</Text>
          </Box>
          <Text dimColor>⏎ create · esc cancel</Text>
        </Card>
      ) : (
        current && (
          <Detail
            row={current}
            news={news}
            newsLines={height !== undefined && height < 30 ? 1 : NEWS_LINES}
          />
        )
      )}
      <KeyBar keys={footer} />
      {message && (
        <Text color="yellow" wrap="truncate">
          {message}
        </Text>
      )}
    </Box>
  );
}

function Card({ accent = "gray", children }: { accent?: string; children: React.ReactNode }) {
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={accent}
      paddingX={1}
      flexShrink={0}
    >
      {children}
    </Box>
  );
}

function Header(props: {
  title: string;
  filter: string;
  waiting: number;
  /** How long the longest-waiting task has waited. */
  oldestWait: string | null;
  working: number;
  idle: number;
  /** Show ⚙ in the top-right corner (opens settings). */
  gear?: boolean;
}) {
  const { waiting, working, idle } = props;
  const none = waiting + working + idle === 0;
  return (
    <Card accent={waiting > 0 ? "red" : "gray"}>
      <Box justifyContent="space-between">
        <Text bold wrap="truncate">
          {props.title}
        </Text>
        <Box flexShrink={0} marginLeft={1}>
          <Text dimColor>{props.filter}</Text>
          {props.gear && (
            <Text color="cyan" bold>
              {" "}
              ⚙
            </Text>
          )}
        </Box>
      </Box>
      {/* one line that truncates: pieces in separate boxes would wrap in a narrow sidebar */}
      <Text wrap="truncate">
        {none && <Text dimColor>no agents running</Text>}
        {waiting > 0 && (
          <Text color="red" bold>
            !{waiting} need{waiting === 1 ? "s" : ""} you
            {props.oldestWait ? ` ${props.oldestWait}` : ""}{" "}
          </Text>
        )}
        {working > 0 && <Text color="green">●{working} working </Text>}
        {idle > 0 && <Text color="yellow">○{idle} idle</Text>}
      </Text>
    </Card>
  );
}

function GoalLine({ row }: { row: GoalRow }) {
  return (
    <Box marginTop={1} paddingX={1} justifyContent="space-between" flexShrink={0}>
      <Text bold color="blue" wrap="truncate">
        {row.title}
      </Text>
      <Box flexShrink={0} marginLeft={1}>
        <Text dimColor>
          {row.done}/{row.total}
        </Text>
      </Box>
    </Box>
  );
}

/** "⧗ after #5" for a task waiting on a chain, else its status badge. */
function rowBadge(row: TaskRow) {
  if (!row.status && row.task.lifecycle === "open" && row.waitsFor.length) {
    return {
      text: `⧗ after ${row.waitsFor.map((id) => `#${id}`).join(" ")}`,
      color: "gray" as const,
    };
  }
  if (!row.status && row.readyToLand) return { text: "⇡ ready to land", color: "green" as const };
  // told to wait its turn for a file (or, a parent, for its subtasks' work to land)
  if (row.status === "idle" && row.writeWait)
    return { text: "⧗ waiting", color: "yellow" as const };
  return badge(row.status, row.task.lifecycle);
}

function TaskLine({ row, selected, inView }: { row: TaskRow; selected: boolean; inView: boolean }) {
  const b = rowBadge(row);
  const inactive = row.task.lifecycle !== "open";
  const fg = selected ? "whiteBright" : undefined;
  return (
    <Box flexDirection="column" flexShrink={0}>
      <Box backgroundColor={selected ? "gray" : undefined}>
        <Text color={inView ? "cyan" : fg}>{inView ? "▶" : " "}</Text>
        <Box flexGrow={1} flexShrink={1} overflow="hidden">
          <Text
            wrap="truncate"
            color={fg}
            bold={selected || inView}
            dimColor={inactive && !selected}
          >
            <Text dimColor={!selected}>{row.guide}</Text>#{row.task.id} {row.task.title}
          </Text>
        </Box>
        {/* the badge never shrinks or wraps; the title gives way */}
        <Box flexShrink={0} marginLeft={1} marginRight={1}>
          {row.unseen > 0 && !inactive && (
            <Text color={selected ? fg : "cyan"} bold>
              •{" "}
            </Text>
          )}
          {row.verdict === "contradicted" && !inactive && (
            <Text color={selected ? fg : "red"} bold>
              ✗{" "}
            </Text>
          )}
          <Text color={selected ? fg : b.color} bold={b.color === "red"} wrap="truncate">
            {b.text}
          </Text>
        </Box>
      </Box>
      {row.nextStep && !inactive && (
        <Box marginLeft={row.guide.length + 1}>
          <Text dimColor wrap="truncate">
            {row.depth > 0 ? "   " : "  "}→ {row.nextStep}
          </Text>
        </Box>
      )}
    </Box>
  );
}

/** Most recent news lines shown in the detail card. */
const NEWS_LINES = 3;

const ago = (iso: string) => formatDuration(iso, new Date().toISOString());

const FLOW_COLOR: Record<string, string> = {
  queued: "gray",
  running: "blue",
  paused: "yellow",
  done: "green",
  blocked: "red",
  stopped: "gray",
};

const STEP_LOOK: Record<Step["status"], { color: string; word: string }> = {
  sent: { color: "gray", word: "sending" },
  running: { color: "blue", word: "running" },
  done: { color: "green", word: "done" },
  blocked: { color: "red", word: "blocked" },
  abandoned: { color: "gray", word: "dropped" },
};

function StepLine({ step }: { step: Step }) {
  const look = STEP_LOOK[step.status];
  const tail = step.summary ?? (step.input ? step.input : "");
  return (
    <Text wrap="truncate">
      <Text color={look.color}>
        ▸ {step.skill} {look.word}
        {step.mode === "auto" ? " (auto)" : ""}
      </Text>
      {tail ? <Text dimColor> · {tail}</Text> : null}
    </Text>
  );
}

/** Facts about the selected task. */
/** "context 62% · rolls over at 75%", or what the rollover is doing now. */
function ContextLine({ pct, rollover, at }: NonNullable<TaskRow["context"]>) {
  const doing =
    rollover === "due" || rollover === "asked"
      ? "rolling over: writing its summary"
      : rollover === "rolling"
        ? "rolling over: starting a fresh session"
        : at === false
          ? "rollover off"
          : `rolls over at ${at}%`;
  const near = at !== false && pct >= at - 10;
  return (
    <Text color={near ? "yellow" : undefined} dimColor={!near} wrap="truncate">
      context {Math.round(pct)}% · {doing}
    </Text>
  );
}

/** The selected task's card. A short terminal gets one news line, so the list keeps room. */
function Detail({
  row,
  news,
  newsLines,
}: {
  row: TaskRow;
  news: HistoryEntry[];
  newsLines: number;
}) {
  const b = badge(row.status, row.task.lifecycle);
  const state = row.status
    ? `${b.text}${row.statusSince ? ` for ${ago(row.statusSince)}` : ""}${row.since ? ` · up ${ago(row.since)}` : ""}`
    : row.task.lifecycle !== "open"
      ? b.text
      : row.since
        ? `· last agent ended ${ago(row.since)} ago`
        : row.waitsFor.length
          ? `⧗ starts when ${row.waitsFor.map((id) => `#${id}`).join(", ")} finish${row.waitsFor.length === 1 ? "es" : ""}`
          : "· never started";
  const sessions = `${row.sessionCount} session${row.sessionCount === 1 ? "" : "s"}${row.task.agent && row.task.agent !== "claude" ? ` · ${row.task.agent}` : ""}`;
  const checkpoint = row.checkpointAt ? `saved ${ago(row.checkpointAt)} ago` : "no checkpoint yet";
  return (
    <Card>
      <Text bold wrap="truncate">
        #{row.task.id} {row.task.title}
      </Text>
      <Text color={b.color} wrap="truncate">
        {state}
      </Text>
      <Text wrap="truncate">
        <Text dimColor>
          {sessions} · {checkpoint}
        </Text>
        {row.verdict === "verified" && <Text color="green"> · ✓ verified</Text>}
        {row.verdict === "contradicted" && (
          <Text color="red" bold>
            {" "}
            · ✗ checks fail
          </Text>
        )}
      </Text>
      {row.task.branch && (
        <Text color="magenta" wrap="truncate">
          ⎇ {row.task.branch}
        </Text>
      )}
      {row.flow && (
        <Text wrap="truncate">
          <Text color={FLOW_COLOR[row.flow.status]}>» {row.flow.line}</Text>
          {row.flow.reason ? <Text dimColor> · {row.flow.reason}</Text> : null}
        </Text>
      )}
      {row.step && !(row.flow && row.step.runId) && <StepLine step={row.step} />}
      {row.writeWait && (
        <Text color="yellow" wrap="truncate">
          ⧗ {row.writeWait}
        </Text>
      )}
      {row.context && <ContextLine {...row.context} />}
      {row.unreadHandoffs > 0 && (
        <Text color="yellow" wrap="truncate">
          ↩ {row.unreadHandoffs} subtask result{row.unreadHandoffs === 1 ? "" : "s"} waiting
        </Text>
      )}
      {row.readyToLand && (
        <Text color="green" wrap="truncate">
          ⇡ ready to land: tandem land {row.task.id}
        </Text>
      )}
      {row.unseen > 0 && (
        <Text color="cyan" bold wrap="truncate">
          • {row.unseen} new since you looked
        </Text>
      )}
      {news.slice(-newsLines).map((e) => (
        <Text key={`${e.at}${e.kind}${e.taskId}${e.text}`} wrap="truncate">
          <Text color={KIND_COLOR[e.kind]}>{HISTORY_SYMBOL[e.kind]}</Text>
          {e.depth ? <Text dimColor> #{e.taskId}</Text> : null} {e.text}
        </Text>
      ))}
    </Card>
  );
}

function KeyBar({ keys }: { keys: [string, string][] }) {
  // Two spaces between hints when they fit on one sidebar line, else one.
  const width = keys.reduce((n, [k, l]) => n + k.length + (l ? l.length + 1 : 0), 0);
  const gap = width + keys.length * 2 <= 36 ? 2 : 1;
  return (
    <Box paddingX={1} flexShrink={0} flexWrap="wrap">
      {keys.map(([k, label]) => (
        <Box key={k} marginRight={gap}>
          <Text color="cyan" bold>
            {k}
          </Text>
          {label && <Text dimColor> {label}</Text>}
        </Box>
      ))}
    </Box>
  );
}

const KIND_COLOR: Record<HistoryKind, string> = {
  created: "gray",
  "session-start": "cyan",
  "session-end": "gray",
  live: "green",
  checkpoint: "magenta",
  verify: "blue",
  handoff: "yellow",
  step: "blue",
  flow: "cyan",
};

const day = (iso: string) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** A task's history, newest first, with a date line whenever the day changes. */
function HistoryList({
  entries,
  offset,
  max,
}: {
  entries: HistoryEntry[];
  offset: number;
  max: number;
}) {
  const newest = [...entries].reverse().slice(offset);
  const lines: { key: string; el: React.ReactNode }[] = [];
  let lastDay = "";
  for (const [i, e] of newest.entries()) {
    if (lines.length >= max) break;
    const d = day(e.at);
    if (d !== lastDay) {
      lastDay = d;
      lines.push({
        key: `d${i}`,
        el: (
          <Text bold color="blue">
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
          <Text color={KIND_COLOR[e.kind]}>{HISTORY_SYMBOL[e.kind]}</Text>{" "}
          <Text dimColor>#{e.taskId}</Text> {e.text}
        </Text>
      ),
    });
  }
  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden" paddingX={1}>
      {entries.length === 0 && <Text dimColor>Nothing yet.</Text>}
      {lines.slice(0, max).map((l) => (
        <Box key={l.key}>{l.el}</Box>
      ))}
    </Box>
  );
}
