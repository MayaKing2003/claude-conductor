import { forkSession, query } from "@anthropic-ai/claude-agent-sdk";
const sid = process.env.CLAUDE_CODE_SESSION_ID;
const dir = "/Users/mayaking/code";
let forkSid = null;
try { ({ sessionId: forkSid } = await forkSession(sid, { dir })); }
catch (e) { console.log("FORK FAILED:", e.message); process.exit(3); }
console.log("fork OK ->", forkSid.slice(0,8));
let answer = "", errored = false;
try {
  const resp = query({
    prompt: "From our prior conversation context only: what is the name of the local web app we've been building, and what TCP port does its server listen on? Answer in one short line. If you have no prior context, reply NO-CONTEXT.",
    options: { resume: forkSid, cwd: dir, maxTurns: 6, allowedTools: [], disallowedTools: ["Bash"] },
  });
  for await (const m of resp) {
    if (m.type === "assistant") for (const b of m.message.content) if (b.type==="text"&&b.text) answer += b.text;
    if (m.type === "result" && m.subtype === "success" && !answer) answer = m.result ?? "";
  }
} catch (e) { errored = true; console.log("query error:", String(e.message).slice(0,80)); }
console.log("ANSWER:", JSON.stringify(answer.trim().slice(0,160)));
const ok = /conductor/i.test(answer) && /4000/.test(answer);
console.log(ok ? "INHERITED CONTEXT ✓" : "no inherited context ✗");
process.exit(ok ? 0 : 1);
