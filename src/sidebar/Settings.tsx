// The settings panel (⚙ in the header, or `,`): the three settings, every command, and
// the files people edit to make Tandem their own.
import { Box, Text, useInput } from "ink";
import { useState } from "react";
import { DEFAULT_ROLLOVER_AT } from "../core/config";

export interface SettingsState {
  bugs: boolean;
  history: boolean;
  rollover: number | false;
}

export interface CommandHelp {
  name: string;
  description: string;
}

export interface CustomFile {
  path: string;
  what: string;
}

export interface SettingsProps {
  read: () => SettingsState;
  toggle: (name: keyof SettingsState, at?: number) => void;
  commands: () => CommandHelp[];
  files: () => CustomFile[];
  close: () => void;
  height: number;
}

export const SETTINGS_TABS = ["Settings", "Commands", "Files"] as const;
type Tab = (typeof SETTINGS_TABS)[number];

const ROWS: { key: keyof SettingsState; label: string; help: (s: SettingsState) => string }[] = [
  {
    key: "bugs",
    label: "Bug log",
    help: (s) =>
      s.bugs
        ? "The test skill logs bugs that took real work. tandem bugs patterns shows what they share."
        : "Off: the test skill logs nothing. On: bugs that took real work are kept 90 days, to improve the skills.",
  },
  {
    key: "history",
    label: "History",
    help: (s) =>
      s.history
        ? "Every checkpoint is kept; opening a task resumes its last conversation."
        : "New sessions start fresh from the task's latest summary; older checkpoints are deleted.",
  },
  {
    key: "rollover",
    label: "Rollover",
    help: (s) =>
      s.rollover === false
        ? "Off: sessions run until Claude compacts them."
        : `At ${s.rollover}% of context, the agent saves a summary and a fresh session continues. ←→ changes it.`,
  },
];

/** Lines to move: arrows, or every j/k in a burst of keys that arrived together ("jj"). */
function steps(input: string, key: { upArrow?: boolean; downArrow?: boolean }): number {
  if (key.upArrow) return -1;
  if (key.downArrow) return 1;
  if (!/^[jk]+$/.test(input)) return 0;
  return [...input].reduce((n, c) => n + (c === "j" ? 1 : -1), 0);
}

const value = (s: SettingsState, k: keyof SettingsState) =>
  k === "rollover" ? (s.rollover === false ? "off" : `${s.rollover}%`) : s[k] ? "on" : "off";

export function SettingsPanel({ read, toggle, commands, files, close, height }: SettingsProps) {
  const [tab, setTab] = useState<Tab>("Settings");
  const [cursor, setCursor] = useState(0);
  const [offset, setOffset] = useState(0);
  const [state, setState] = useState(read);
  const [error, setError] = useState<string>();
  // rows for the list; each command or file takes two (name, then what it does)
  const space = Math.max(2, Math.floor((height - 9) / 2));

  const apply = (name: keyof SettingsState, at?: number) => {
    try {
      toggle(name, at);
      setState(read());
      setError(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useInput((input, key) => {
    if (key.escape || input === "q" || input === "," || (key.ctrl && input === "c")) return close();
    const move = (d: number) => {
      const i = (SETTINGS_TABS.indexOf(tab) + d + SETTINGS_TABS.length) % SETTINGS_TABS.length;
      setTab(SETTINGS_TABS[i] as Tab);
      setOffset(0);
    };
    if (key.tab) return move(key.shift ? -1 : 1);
    const n = Number(input);
    if (n >= 1 && n <= SETTINGS_TABS.length) {
      setTab(SETTINGS_TABS[n - 1] as Tab);
      setOffset(0);
      return;
    }
    if (tab === "Settings") {
      const row = ROWS[cursor] as (typeof ROWS)[number];
      const step = steps(input, key);
      if (step) setCursor((c) => Math.min(ROWS.length - 1, Math.max(0, c + step)));
      else if (key.return || input === " ") apply(row.key);
      else if (row.key === "rollover" && (key.leftArrow || key.rightArrow)) {
        const cur = state.rollover === false ? DEFAULT_ROLLOVER_AT : state.rollover;
        apply("rollover", Math.min(95, Math.max(50, cur + (key.rightArrow ? 5 : -5))));
      }
      return;
    }
    const total = tab === "Commands" ? commands().length : files().length;
    const step = steps(input, key);
    if (step) setOffset((o) => Math.min(Math.max(0, total - 1), Math.max(0, o + step)));
    else if (key.pageDown) setOffset((o) => Math.min(Math.max(0, total - 1), o + space));
    else if (key.pageUp) setOffset((o) => Math.max(0, o - space));
  });

  return (
    <Box flexDirection="column" height={height}>
      <Box borderStyle="round" borderColor="cyan" paddingX={1} flexShrink={0}>
        <Text bold>⚙ Settings</Text>
      </Box>
      <Box paddingX={1} flexShrink={0}>
        {SETTINGS_TABS.map((t, i) => (
          <Text
            key={t}
            color={t === tab ? "cyan" : undefined}
            bold={t === tab}
            dimColor={t !== tab}
          >
            {i > 0 ? " │ " : ""}
            {t === tab ? `[${t}]` : t}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column" paddingX={1} marginTop={1} flexGrow={1} overflow="hidden">
        {tab === "Settings" &&
          ROWS.map((r, i) => (
            <Box key={r.key} flexDirection="column" marginBottom={i === cursor ? 1 : 0}>
              <Box justifyContent="space-between">
                <Text color={i === cursor ? "cyan" : undefined} bold={i === cursor}>
                  {i === cursor ? "› " : "  "}
                  {r.label}
                </Text>
                <Text color={value(state, r.key) === "off" ? "gray" : "green"} bold>
                  {value(state, r.key)}
                </Text>
              </Box>
              {i === cursor && (
                <Text dimColor wrap="wrap">
                  {r.help(state)}
                </Text>
              )}
            </Box>
          ))}
        {tab === "Commands" &&
          commands()
            .slice(offset, offset + space)
            .map((c) => (
              <Box key={c.name} flexDirection="column" flexShrink={0}>
                <Text color="cyan" wrap="truncate-end">
                  tandem {c.name}
                </Text>
                <Text dimColor wrap="truncate-end">
                  {"  "}
                  {c.description}
                </Text>
              </Box>
            ))}
        {tab === "Files" &&
          files()
            .slice(offset, offset + space)
            .map((f) => (
              <Box key={f.path} flexDirection="column" flexShrink={0}>
                <Text color="cyan" wrap="truncate-start">
                  {f.path}
                </Text>
                <Text dimColor wrap="truncate-end">
                  {"  "}
                  {f.what}
                </Text>
              </Box>
            ))}
      </Box>
      {error && (
        <Text color="red" wrap="wrap">
          {error}
        </Text>
      )}
      <Box paddingX={1} flexShrink={0} flexWrap="wrap">
        <Text dimColor>
          {tab === "Settings" ? "↑↓ pick · ⏎ on/off · " : "↑↓ scroll · "}tab next · esc close
        </Text>
      </Box>
    </Box>
  );
}
