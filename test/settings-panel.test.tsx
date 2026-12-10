// The sidebar's settings panel (⚙ or `,`) and the mouse filter behind the ⚙ click.
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli/index";
import { App } from "../src/sidebar/App";
import { commandList, customFiles } from "../src/sidebar/index";
import type { Row } from "../src/sidebar/model";
import { takeClicks } from "../src/sidebar/mouse";
import type { SettingsState } from "../src/sidebar/Settings";

const tick = () => new Promise((r) => setTimeout(r, 30));
const ESC = "\u001B";
const rows: Row[] = [{ kind: "goal", key: "g1", goalId: 1, title: "G", done: 0, total: 0 }];

function setup() {
  let state: SettingsState = { bugs: false, history: true, rollover: 75 };
  const calls: string[] = [];
  let click: ((col: number, row: number) => void) | undefined;
  const settings = {
    read: () => state,
    toggle: (name: keyof SettingsState, at?: number) => {
      calls.push(`${name}${at === undefined ? "" : `:${at}`}`);
      if (name === "rollover") {
        if (at !== undefined && (at < 50 || at > 95)) throw new Error("rollover must be 50 to 95");
        state = { ...state, rollover: at ?? (state.rollover === false ? 75 : false) };
      } else state = { ...state, [name]: !state[name] };
    },
    commands: () => [
      { name: "toggle", description: "Turn a setting on or off" },
      { name: "bugs", description: "The bug log" },
    ],
    files: () => [{ path: "/cfg/config.json", what: "Settings" }],
  };
  const app = render(
    <App
      title="baton · demo"
      load={() => rows}
      open={() => {}}
      settings={settings}
      clicks={(h) => {
        click = h;
        return () => {
          click = undefined;
        };
      }}
      height={30}
    />,
  );
  return { ...app, calls, click: (c: number, r: number) => click?.(c, r) };
}

describe("settings panel", () => {
  it("shows ⚙ in the header and opens with ,", async () => {
    const { lastFrame, stdin } = setup();
    expect(lastFrame()).toContain("⚙");
    stdin.write(",");
    await tick();
    expect(lastFrame()).toMatch(/\[Settings\][\s\S]*Bug log[\s\S]*off/);
    stdin.write(ESC);
    await tick();
    expect(lastFrame()).not.toContain("[Settings]");
  });

  it("flips settings with ⏎ and moves the rollover threshold with arrows", async () => {
    const { lastFrame, stdin, calls } = setup();
    stdin.write(",");
    await tick();
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toMatch(/Bug log\s+on/);
    stdin.write("jj");
    await tick();
    stdin.write("\u001B[C"); // right
    await tick();
    expect(lastFrame()).toMatch(/Rollover\s+80%/);
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toMatch(/Rollover\s+off/);
    expect(calls).toEqual(["bugs", "rollover:80", "rollover"]);
  });

  it("lists commands and files on their tabs", async () => {
    const { lastFrame, stdin } = setup();
    stdin.write(",");
    await tick();
    stdin.write("\t");
    await tick();
    expect(lastFrame()).toMatch(/\[Commands\][\s\S]*baton toggle[\s\S]*Turn a setting/);
    stdin.write("3");
    await tick();
    expect(lastFrame()).toMatch(/\[Files\][\s\S]*\/cfg\/config.json/);
  });

  it("a click on ⚙ opens and closes it; clicks elsewhere don't", async () => {
    const { lastFrame, click } = setup();
    click(5, 10);
    await tick();
    expect(lastFrame()).not.toContain("[Settings]");
    click(99, 2); // the test terminal is 100 columns wide; ⚙ sits at the right edge
    await tick();
    expect(lastFrame()).toContain("[Settings]");
    click(99, 2);
    await tick();
    expect(lastFrame()).not.toContain("[Settings]");
  });
});

describe("the ⚙ click filter", () => {
  it("turns left clicks into events and passes keys through", () => {
    expect(takeClicks("j\u001B[<0;37;2Mk")).toEqual({ clicks: [[37, 2]], rest: "jk", held: "" });
    // release, wheel, and right button are dropped, not typed
    expect(takeClicks("\u001B[<0;3;4m\u001B[<64;3;4M\u001B[<2;3;4M")).toEqual({
      clicks: [],
      rest: "",
      held: "",
    });
    expect(takeClicks("\u001B[A")).toEqual({ clicks: [], rest: "\u001B[A", held: "" });
  });

  it("holds a click cut off between reads, so its tail is never typed as keys", () => {
    const first = takeClicks("x\u001B[<0;3");
    expect(first).toEqual({ clicks: [], rest: "x", held: "\u001B[<0;3" });
    expect(takeClicks(`${first.held}7;2M`)).toEqual({ clicks: [[37, 2]], rest: "", held: "" });
    expect(takeClicks(ESC)).toEqual({ clicks: [], rest: ESC, held: "" }); // the esc key
  });
});

describe("the panel's lists", () => {
  it("has every visible command, and none of Baton's internal ones", () => {
    const names = commandList(buildProgram()).map((c) => c.name);
    for (const n of ["toggle", "bugs", "bugs patterns", "style init", "flow", "plan"]) {
      expect(names).toContain(n);
    }
    for (const n of ["hook", "statusline", "rollover", "mcp", "help"]) {
      expect(names).not.toContain(n);
    }
  });

  it("points at the files that customize Baton", () => {
    const paths = customFiles().map((f) => f.path);
    expect(paths).toContain(".baton/style.md");
    expect(paths).toContain(".baton/deploy.md");
    expect(paths.some((p) => p.endsWith("config.json"))).toBe(true);
    // personal files read from ~ when they're under the home folder
    const cfg = process.env.TAM_CONFIG_DIR as string;
    expect(customFiles(cfg.slice(0, cfg.lastIndexOf("/")))[0]?.path).toMatch(/^~\/.*config\.json$/);
  });
});
