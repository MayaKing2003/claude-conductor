import { useEffect, useReducer, useRef, useState } from "react";
import type { ClientMsg, ServerMsg, GoalMeta, GoalPlans, SavedSubtask, SubtaskMeta, Suggestion } from "./protocol.js";
import { HomePage } from "./components/HomePage.js";
import { GoalPage } from "./components/GoalPage.js";
import { ConnectionSymbol } from "./components/ConnectionSymbol.js";

const WS_URL = "ws://localhost:4000";

export interface UiSubtask {
  id: string;
  title: string;
  slug: string;
  description?: string;
  status: SubtaskMeta["status"];
  log: string;
}

export interface ActivityEntry {
  running?: { id: string; label: string; startedAt: number };
  last?: { durationMs: number; outputTokens: number; costUsd: number; status: string };
}

interface State {
  goals: GoalMeta[];
  scope: { repoRoot: string; scopeDir: string } | null;
  activeGoal: { slug: string; title: string } | null;
  goalDoc: string | null;
  changesDoc: string | null;
  status: string;
  parentLog: string;
  parentIdle: boolean;
  subtasks: UiSubtask[];
  savedSubtasks: SavedSubtask[];
  plans: GoalPlans;
  suggestions: Suggestion[];
  claudeOk: boolean;
  goalReady: boolean;
  activity: Record<string, ActivityEntry>;
  error: string | null;
}

const noPlans: GoalPlans = { goalPlan: null, subtaskPlans: [] };

const initialState: State = {
  goals: [],
  scope: null,
  activeGoal: null,
  goalDoc: null,
  changesDoc: null,
  status: "",
  parentLog: "",
  parentIdle: true,
  subtasks: [],
  savedSubtasks: [],
  plans: noPlans,
  suggestions: [],
  claudeOk: false,
  goalReady: false,
  activity: {},
  error: null,
};

type Action =
  | ServerMsg
  | { type: "ui_clear_parent" }
  | { type: "ui_dismiss_error" }
  | { type: "ui_remove_suggestion"; title: string };

function applyPlan(plans: GoalPlans, scope: "goal" | "subtask", slug: string | undefined, content: string): GoalPlans {
  if (scope === "goal") return { ...plans, goalPlan: content };
  const rest = plans.subtaskPlans.filter((p) => p.slug !== slug);
  return { ...plans, subtaskPlans: [{ slug: slug!, content }, ...rest] };
}

function reducer(state: State, msg: Action): State {
  switch (msg.type) {
    case "ui_clear_parent":
      return { ...state, parentLog: "" };
    case "ui_dismiss_error":
      return { ...state, error: null };
    case "ui_remove_suggestion":
      return { ...state, suggestions: state.suggestions.filter((s) => s.title !== msg.title) };
    case "suggested_subtasks":
      return { ...state, suggestions: msg.items };
    case "saved_subtasks":
      return { ...state, savedSubtasks: msg.items };
    case "goal_ready":
      return { ...state, goalReady: true };
    case "status":
      return { ...state, status: msg.text };
    case "claude_status":
      return { ...state, claudeOk: msg.ok };
    case "goals_list":
      return { ...state, goals: msg.goals };
    case "goal_stage_changed":
      return { ...state, goals: state.goals.map((g) => (g.slug === msg.slug ? { ...g, stage: msg.stage } : g)) };
    case "snapshot":
      return {
        ...state,
        goals: msg.goals,
        scope: msg.scope,
        activeGoal: msg.activeGoal,
        goalDoc: msg.goalDoc,
        changesDoc: msg.changesDoc,
        parentLog: msg.parentLog,
        savedSubtasks: msg.savedSubtasks,
        plans: msg.plans,
        suggestions: msg.suggestions,
        claudeOk: msg.claudeOk,
        goalReady: msg.ready,
        subtasks: msg.subtasks.map((m) => ({ ...m, log: "" })),
      };
    case "goal_opened":
      return {
        ...state,
        activeGoal: { slug: msg.slug, title: msg.title },
        savedSubtasks: msg.savedSubtasks,
        plans: msg.plans,
        suggestions: msg.suggestions,
        goalReady: msg.ready,
        subtasks: [],
        parentLog: "",
        goalDoc: null,
        changesDoc: null,
        error: null,
      };
    case "goal_closed":
      return {
        ...state,
        activeGoal: null,
        subtasks: [],
        savedSubtasks: [],
        plans: noPlans,
        suggestions: [],
        goalReady: false,
        parentLog: "",
        goalDoc: null,
        changesDoc: null,
      };
    case "changes_doc":
      return { ...state, changesDoc: msg.text };
    case "goal_doc":
      return { ...state, goalDoc: msg.text };
    case "plan_saved":
      return { ...state, plans: applyPlan(state.plans, msg.scope, msg.slug, msg.content) };
    case "parent_output":
      return { ...state, parentLog: state.parentLog + msg.text, parentIdle: false };
    case "parent_idle":
      return { ...state, parentIdle: true };
    case "subtask_spec_written":
      return {
        ...state,
        subtasks: [
          ...state.subtasks,
          { id: msg.id, title: msg.title, slug: msg.slug, description: msg.description, status: "briefed", log: "" },
        ],
      };
    case "subtask_started":
      return {
        ...state,
        subtasks: state.subtasks.some((s) => s.id === msg.id)
          ? state.subtasks.map((s) => (s.id === msg.id ? { ...s, status: "running" } : s))
          : [
              ...state.subtasks,
              { id: msg.id, title: msg.title, slug: msg.slug, description: msg.description, status: "running", log: "" },
            ],
      };
    case "subtask_output":
      return {
        ...state,
        subtasks: state.subtasks.map((s) => (s.id === msg.id ? { ...s, log: s.log + msg.text } : s)),
      };
    case "subtask_status":
      return {
        ...state,
        subtasks: state.subtasks.map((s) => (s.id === msg.id ? { ...s, status: msg.status } : s)),
      };
    case "subtask_closed": {
      const closed = state.subtasks.find((s) => s.id === msg.id);
      const saved =
        msg.reason === "saved" && closed && !state.savedSubtasks.some((x) => x.slug === closed.slug)
          ? [{ slug: closed.slug, title: closed.title }, ...state.savedSubtasks]
          : state.savedSubtasks;
      return { ...state, subtasks: state.subtasks.filter((s) => s.id !== msg.id), savedSubtasks: saved };
    }
    case "command_started": {
      const prev = state.activity[msg.owner] ?? {};
      return {
        ...state,
        activity: {
          ...state.activity,
          [msg.owner]: { ...prev, running: { id: msg.id, label: msg.label, startedAt: msg.startedAt } },
        },
      };
    }
    case "command_finished": {
      const prev = state.activity[msg.owner] ?? {};
      return {
        ...state,
        activity: {
          ...state.activity,
          [msg.owner]: {
            running: prev.running?.id === msg.id ? undefined : prev.running,
            last: { durationMs: msg.durationMs, outputTokens: msg.outputTokens, costUsd: msg.costUsd, status: msg.status },
          },
        },
      };
    }
    case "error":
      return { ...state, error: msg.text };
    default:
      return state;
  }
}

function useHashRoute(): [string, (hash: string) => void] {
  const [hash, setHash] = useState(() => window.location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(window.location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [hash, (h: string) => (window.location.hash = h)];
}

const THEMES = ["light", "dark", "light-pink", "dark-pink"] as const;
type Theme = (typeof THEMES)[number];
const THEME_LABEL: Record<Theme, string> = {
  light: "Light",
  dark: "Dark",
  "light-pink": "Light Pink",
  "dark-pink": "Dark Pink",
};

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [connected, setConnected] = useState(false);
  const [hash, navigate] = useHashRoute();
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem("cc-theme") as Theme) || "dark");
  const [now, setNow] = useState(() => Date.now());
  const wsRef = useRef<WebSocket | null>(null);

  // Tick once a second so running-command elapsed times update live.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("cc-theme", theme);
  }, [theme]);

  useEffect(() => {
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;
    ws.onopen = () => setConnected(true);
    ws.onclose = () => setConnected(false);
    ws.onmessage = (e) => dispatch(JSON.parse(e.data) as ServerMsg);
    return () => ws.close();
  }, []);

  const send = (msg: ClientMsg) => wsRef.current?.send(JSON.stringify(msg));

  useEffect(() => {
    if (state.activeGoal) navigate(`#/${state.activeGoal.slug}`);
  }, [state.activeGoal?.slug]);
  useEffect(() => {
    if (!state.activeGoal && hash !== "#/") navigate("#/");
  }, [state.activeGoal]);

  const onGoalPage = hash.startsWith("#/") && hash.length > 2 && !!state.activeGoal;

  return (
    <div className="app">
      <header>
        <div className="header-inner">
          <span className="brand-icon" aria-hidden="true">
            {/* conductor's baton with motion arcs */}
            <svg width="26" height="26" viewBox="0 0 24 24">
              <circle cx="6.5" cy="17.5" r="2.1" className="baton-knob" />
              <line x1="7.9" y1="16.1" x2="16.5" y2="7.5" />
              <path d="M18 6.4 q2.3 0.6 2.4 3" />
              <path d="M16.8 4.6 q3.8 0.7 3.9 4.6" />
            </svg>
          </span>
          <h1>Claude Conductor</h1>
          <ConnectionSymbol connected={connected} claudeOk={state.claudeOk} />
          <div className="header-spacer" />
          {onGoalPage && (
            <button className="ghost small-btn" onClick={() => navigate("#/")}>
              ← Home
            </button>
          )}
          <label className="theme-select">
            Theme
            <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
              {THEMES.map((t) => (
                <option key={t} value={t}>
                  {THEME_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <main className="main">
        {state.error && (
          <pre className="error" onClick={() => dispatch({ type: "ui_dismiss_error" })} title="click to dismiss">
            {state.error}
          </pre>
        )}

        {onGoalPage ? (
          <GoalPage
            title={state.activeGoal!.title}
            stage={state.goals.find((g) => g.slug === state.activeGoal!.slug)?.stage ?? "Plan"}
            scope={state.scope}
            goalDoc={state.goalDoc}
            changesDoc={state.changesDoc}
            status={state.status}
            parentLog={state.parentLog}
            parentIdle={state.parentIdle}
            subtasks={state.subtasks}
            savedSubtasks={state.savedSubtasks}
            plans={state.plans}
            suggestions={state.suggestions}
            activity={state.activity}
            now={now}
            ready={state.goalReady}
            onBackHome={() => navigate("#/")}
            onCloseGoal={() => send({ type: "close_goal" })}
            onAdvanceStage={() => send({ type: "advance_stage", slug: state.activeGoal!.slug })}
            onBackStage={() => send({ type: "back_stage", slug: state.activeGoal!.slug })}
            onParentSend={(text) => send({ type: "parent_message", text })}
            onClearParent={() => dispatch({ type: "ui_clear_parent" })}
            onNewSubtask={(title, description) => send({ type: "create_subtask", title, description })}
            onCloseSubtask={(id) => send({ type: "close_subtask", id })}
            onIngestSubtask={(id) => send({ type: "ingest_subtask", id })}
            onSuggestChanges={() => send({ type: "suggest_changes" })}
            onSuggestChangesInScope={() => send({ type: "suggest_changes", inScopeOnly: true })}
            onReopenSubtask={(slug) => send({ type: "reopen_subtask", slug })}
            onDeleteSubtask={(slug) => send({ type: "delete_subtask", slug })}
            onSubtaskMessage={(id, text) => send({ type: "subtask_message", id, text })}
            onCancelCommand={(id) => send({ type: "cancel_command", id })}
            onSaveGoalPlan={() => send({ type: "save_plan", scope: "goal" })}
            onEditGoalPlan={(instruction) => send({ type: "edit_plan", scope: "goal", instruction })}
            onSaveSubtaskPlan={(id) => send({ type: "save_plan", scope: "subtask", id })}
            onAcceptSuggestion={(s) => {
              send({ type: "create_subtask", title: s.title, description: s.description });
              dispatch({ type: "ui_remove_suggestion", title: s.title });
            }}
            onRejectSuggestion={(s) => dispatch({ type: "ui_remove_suggestion", title: s.title })}
          />
        ) : (
          <HomePage
            connected={connected}
            goals={state.goals}
            activeGoal={state.activeGoal}
            status={state.status}
            onCreateGoal={(title, description) => send({ type: "create_goal", title, description })}
            onAutoGoal={() => send({ type: "create_goal_auto" })}
            onUploadGoal={async (title, file) => {
              const r = await fetch(
                `http://localhost:4000/goals/file?title=${encodeURIComponent(title)}&name=${encodeURIComponent(file.name)}`,
                { method: "POST", body: file },
              );
              if (!r.ok) {
                const b = await r.json().catch(() => ({}));
                dispatch({ type: "error", text: b.error ?? `Upload failed (${r.status})` });
              }
            }}
            onOpenGoal={(slug) => send({ type: "open_goal", slug })}
            onCloseGoal={() => send({ type: "close_goal" })}
            onDeleteGoal={(slug) => send({ type: "delete_goal", slug })}
            onAdvanceStage={(slug) => send({ type: "advance_stage", slug })}
            onBackStage={(slug) => send({ type: "back_stage", slug })}
            onResume={() => state.activeGoal && navigate(`#/${state.activeGoal.slug}`)}
          />
        )}
      </main>
    </div>
  );
}
