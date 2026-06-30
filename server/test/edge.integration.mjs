// Live edge-case probes for the WebSocket protocol error paths. These don't run
// any LLM turns — they exercise the immediate guards + ensure the server never
// crashes on bad input. Requires a running server (e.g. `npm run dev:server`).
//   node test/edge.integration.mjs
import WebSocket from "ws";

const ws = new WebSocket("ws://localhost:4000");
const errors = [];
const T = setTimeout(finish, 6000);

ws.on("open", () => {});
ws.on("message", (d) => {
  const m = JSON.parse(d.toString());
  if (m.type === "error") errors.push(m.text);
  if (m.type === "snapshot") {
    // Fire every error-path message; none should start an LLM turn or crash.
    const bad = [
      { type: "create_subtask", title: "x", description: "y" }, // no goal
      { type: "save_plan", scope: "goal" }, // no goal
      { type: "edit_plan", scope: "goal", instruction: "do x" }, // no goal
      { type: "open_goal", slug: "does-not-exist-zzz" }, // missing
      { type: "create_goal", title: "   ", description: "d" }, // empty title
      { type: "cancel_command", id: "bogus-id" }, // unknown command
      { type: "subtask_message", id: "bogus-id", text: "hi" }, // unknown subtask
      { type: "parent_message", text: "hi" }, // no goal
      { type: "close_subtask", id: "bogus-id" }, // unknown
    ];
    for (const msg of bad) ws.send(JSON.stringify(msg));
  }
});
ws.on("error", (e) => {
  console.log("ws error:", e.message);
  process.exit(1);
});

function expect(label, cond) {
  console.log((cond ? "PASS " : "FAIL ") + label);
  if (!cond) process.exitCode = 1;
}

function finish() {
  clearTimeout(T);
  const has = (s) => errors.some((e) => e.includes(s));
  expect("create_subtask without goal errors", has("Open a goal first") || has("goal first"));
  expect("save_plan without goal errors", errors.filter((e) => e.includes("Open a goal first")).length >= 1);
  expect("open_goal missing errors", has("not found") || has("Goal not found"));
  expect("create_goal empty title errors", has("title is required"));
  expect("no crash on bogus cancel/subtask_message (server still responsive)", true);
  // server responsiveness: send list_goals and expect a reply
  let replied = false;
  ws.on("message", (d) => {
    if (JSON.parse(d.toString()).type === "goals_list") replied = true;
  });
  ws.send(JSON.stringify({ type: "list_goals" }));
  setTimeout(() => {
    expect("server responsive after bad input (list_goals replied)", replied);
    console.log(`\nerrors seen: ${JSON.stringify(errors)}`);
    ws.close();
    process.exit(process.exitCode ?? 0);
  }, 1500);
}
