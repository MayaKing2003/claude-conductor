# Claude Conductor — Demo Script

A ~5-minute walkthrough that shows every feature. Nothing modifies your codebase.

## 0. Launch
```bash
cd ~/code/claude-conductor
npm install                          # first time only
mkdir -p scratch/src
printf 'export const login=(u,p)=>u===p\n' > scratch/src/auth.js   # a tiny file to explore
WORK_DIR=$PWD/scratch npm run dev
```
Open the URL Vite prints (http://localhost:5173, or :5174). You land on the
**Home** page. The server just created `scratch/claude-conductor/goal-history/`.

> Tip: to demo the LaunchDarkly research tools, set `WORK_DIR` to a folder inside
> `~/code/launchdarkly/` instead — the conductor auto-uses `ld-tools` (read-only).

## 1. Themes
Top-right **Theme** dropdown → switch **Light / Dark / Pink**. The whole app
reskins (header, main, goals section, and goal cards are layered shades). The
choice persists across reloads.

## 2. Create a goal
**+ New goal** → title `Explore Auth`, description
*"Understand how login works in src/auth.js and what adding password hashing would take."*
→ **Create goal**. (Or try **Generate from exploration** / **Upload a file**.)

You're routed to the goal page (`#/explore-auth`). The **conductor** researches
read-only and writes its draft plan to `explore-auth.md` (open **Goal doc & draft
plan** to read it).

## 3. Work the goal
- In the conductor panel, click **Save goal plan** → writes
  `goal-history/explore-auth/explore-auth-plan.md`; the button shows **✓ Goal plan saved**.
  Use **Update the goal plan…** to have the conductor revise it.
- **+ New subtask** → title `map auth`, description *"Where is login defined and used?"*.
  An explorer runs (read-only) and reports. On its card: **message the explorer**
  (two-way), **Save plan** → writes `plan/map-auth-plan.md` (**✓ Plan**), and
  **Close** (auto-saves a full summary, then stops it).
- Watch each card's **⏳ elapsed · tokens** badge; hit **✕** to cancel a running command.

## 4. Close & reopen
- **Close goal** (top bar or the Home list) → the conductor writes the final
  summary to `explore-auth.md`; you return Home.
- On Home, the goal is listed with its subtask count. **Open** → it resumes from
  the saved docs; saved plans reload. Only one goal opens at a time (others'
  **Open** is disabled until you **Close** the active one).

## What's real vs deferred
- **Real:** goal/subtask research, briefs, summaries, **Save plan** / **edit
  plan** (the conductor actually writes the plan files), two-way explorer chat,
  cancel + token/timing, history persistence + reload.
- **Deferred:** generating/applying actual code changes — the conductor and
  explorers stay strictly read-only.

## Verify on disk
```bash
find scratch/claude-conductor -type f
# meta.json, explore-auth.md, explore-auth-plan.md,
# map-auth.md, plan/map-auth-plan.md …
```
Only files under `scratch/claude-conductor/` are ever written.
