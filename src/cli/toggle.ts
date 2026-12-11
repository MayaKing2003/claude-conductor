// `tandem toggle <setting>`: flip the bug log, history, or rollover. `tandem bugs`: the bug
// log and the patterns in it.
import type { Command } from "commander";
import {
  bugLogPath,
  findPatterns,
  MAX_BUG_AGE_DAYS,
  MAX_BUGS,
  readBugs,
  readSettings,
  SETTINGS,
  type Setting,
  TamError,
  type TandemConfig,
  toggleSetting,
} from "../core";
import { action, MORE, parsePositive, TASKS } from "./output";
import { colorFor, dim } from "./style";

type Settings = Pick<TandemConfig, Setting>;

const state = (on: boolean) => (on ? colorFor.green("on") : dim("off"));

const describe: Record<Setting, (s: Settings) => string> = {
  bugs: (s) =>
    s.bugs
      ? `Bug log ${state(true)}: the test skill logs bugs that took real work to ${bugLogPath()} (last ${MAX_BUG_AGE_DAYS} days, at most ${MAX_BUGS}). See them with tandem bugs; patterns with tandem bugs patterns.`
      : `Bug log ${state(false)}: nothing new is logged. What's there stays until it ages out.`,
  history: (s) =>
    s.history
      ? `History ${state(true)}: every checkpoint is kept, and starting a task resumes its last conversation.`
      : `History ${state(false)}: new sessions start fresh from the task's latest summary, saving a checkpoint deletes the task's older ones, and agents aren't reminded to checkpoint. The latest summary of each task is always kept.`,
  rollover: (s) =>
    s.rollover === false
      ? `Rollover ${state(false)}: sessions run until Claude compacts them.`
      : `Rollover ${state(true)} at ${s.rollover}%: when a Claude session has used that much of its context, it updates the task's summary and a fresh session continues from it.`,
};

export function registerToggleCommands(program: Command): void {
  program
    .command("toggle [setting]")
    .helpGroup(MORE)
    .description(`Turn a setting on or off: ${SETTINGS.join(", ")} (no setting: show them all)`)
    .option("--at <percent>", "rollover: the context percent to roll over at (50-95)")
    .action(
      action(
        (_ctx, name: string | undefined, opts: { at?: string }) => {
          if (name === undefined) return { settings: readSettings() };
          if (!(SETTINGS as readonly string[]).includes(name)) {
            throw new TamError(
              "INVALID_INPUT",
              `no setting called ${name}`,
              `settings: ${SETTINGS.join(", ")}`,
            );
          }
          if (opts.at !== undefined && name !== "rollover") {
            throw new TamError("INVALID_INPUT", "--at only applies to rollover");
          }
          const at = opts.at === undefined ? undefined : Number(opts.at);
          const config = toggleSetting(name as Setting, at);
          return { setting: name as Setting, settings: readSettingsFrom(config) };
        },
        (r) =>
          "setting" in r && r.setting
            ? describe[r.setting](r.settings)
            : [
                ...SETTINGS.map((s) => describe[s](r.settings)),
                dim("Flip one: tandem toggle <setting>"),
              ].join("\n"),
        { db: false },
      ),
    );

  const bugs = program
    .command("bugs")
    .helpGroup(TASKS)
    .description("The bug log: bugs the test skill fixed that took real work (newest first)")
    .option("-n, --limit <n>", "how many to show", "20")
    .action(
      action(
        (_ctx, opts: { limit: string }) =>
          readBugs().reverse().slice(0, parsePositive(opts.limit, "--limit")),
        (list) => {
          if (!list.length) {
            return readSettings().bugs
              ? "No bugs logged yet."
              : `No bugs logged. The bug log is off: tandem toggle bugs`;
          }
          return list
            .map(
              (b) =>
                `${dim(b.at.slice(0, 10))} ${b.title} ${dim(`[${b.category}, ${b.attempts} attempt${b.attempts === 1 ? "" : "s"}, ${b.repo}]`)}\n  ${dim("cause:")} ${b.rootCause}\n  ${dim("lesson:")} ${b.lesson}`,
            )
            .join("\n");
        },
        { db: false },
      ),
    );

  bugs
    .command("patterns")
    .description("What the logged bugs have in common, to improve the skills")
    .action(
      action(
        () => findPatterns(readBugs()),
        (p) => {
          if (!p.total) return "No bugs logged yet.";
          const tallies = (t: { key: string; count: number }[]) =>
            t.map((x) => `${x.key} ${x.count}`).join(" · ");
          return [
            `${p.total} bug${p.total === 1 ? "" : "s"} since ${p.since?.slice(0, 10)}, ${p.attempts} fix attempts on average`,
            `By kind:          ${tallies(p.byCategory)}`,
            `Should have been caught in: ${tallies(p.byMissedBy)}`,
            `By repo:          ${tallies(p.byRepo)}`,
            "",
            "Lessons (similar ones merged, most repeated first):",
            ...p.lessons
              .slice(0, 15)
              .map(
                (l) =>
                  `  ${l.count > 1 ? `${l.count}× ` : ""}${l.text} ${dim(`[${l.categories.join(", ")}]`)}`,
              ),
            "",
            dim("To turn these into skill changes, run /tandem:research bugs in an agent."),
          ].join("\n");
        },
        { db: false },
      ),
    );
}

const readSettingsFrom = (c: TandemConfig): Settings => ({
  bugs: c.bugs,
  history: c.history,
  rollover: c.rollover,
});
