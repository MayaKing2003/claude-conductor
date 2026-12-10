#!/usr/bin/env node
// A stand-in agent for `baton demo`: replays a short scripted scene in an agent pane so the
// halfway demo project has agents that "need you" and are "working" the moment it opens.
// It ignores the agent arguments tam passes. Any key prints a note; ctrl+c exits.
const scene = process.env.DEMO_SCENE ?? "working";
const title = process.env.DEMO_TASK ?? "task";
const w = (s = "") => process.stdout.write(`${s}\n`);
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const pink = (s) => `\x1b[38;5;205m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.stdout.write("\x1b[2J\x1b[H");
w(`${pink("◆")} ${bold(title)}  ${dim("· demo replay")}`);
w();

const SCENES = {
  waiting: async () => {
    w(`${green("⏺")} Read ${bold("src/store.js")} ${dim("(38 lines)")}`);
    w(`${green("⏺")} Edit ${bold("src/cli.js")} ${dim("+42 −3")}`);
    w(`    ${dim("added `add <name> --ingredients a,b,c` and `list [--tag t]`")}`);
    w(`${green("⏺")} saved a checkpoint ${dim("(baton)")}`);
    w();
    w(`${red("?")} ${bold("Allow this command?")}`);
    w(`    ${pink("rm -rf data/ && node src/cli.js add 'Pancakes' --ingredients flour,egg,milk")}`);
    w();
    w(
      `    ${bold("1)")} yes    ${bold("2)")} yes, and don't ask again    ${bold("3)")} no, tell it why`,
    );
  },
  working: async () => {
    const lines = [
      [`${green("⏺")} Read ${bold("src/store.js")}`, 600],
      [`${green("⏺")} Write ${bold("src/search.js")} ${dim("+27")}`, 900],
      [`    ${dim("matches every ingredient given, case-insensitive")}`, 500],
      [`${green("⏺")} delegate_task ${dim("(baton)")} → #7 Write search tests`, 900],
      [`    ${dim("child works in its own git worktree")}`, 600],
      [`${green("⏺")} Bash ${bold("node --test")}`, 1200],
      [`    ${green("✓")} ${dim("5 passing")}`, 600],
    ];
    for (const [l, ms] of lines) {
      w(l);
      await sleep(ms);
    }
    w();
    const spin = ["✻", "✺", "✹", "✸", "✷", "✶"];
    const started = Date.now();
    for (let i = 0; ; i++) {
      const s = Math.round((Date.now() - started) / 1000);
      process.stdout.write(
        `\r${pink(spin[i % spin.length])} Ranking results by how many ingredients match… ${dim(`(${s}s · esc to interrupt)`)}`,
      );
      await sleep(250);
    }
  },
};

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on("data", (d) => {
    if (d[0] === 3) process.exit(0); // ctrl+c
    if (d[0] === 17) return; // ctrl+q is tmux's (back to the sidebar)
    w();
    w(
      dim(
        "(demo replay: this pane is scripted. Press ctrl+q for the sidebar; ⏎ on a task with no agent starts a real one.)",
      ),
    );
  });
}
await (SCENES[scene] ?? SCENES.working)();
setInterval(() => {}, 1 << 30);
