import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createGoal,
  createTask,
  type Db,
  notifyUrl,
  openDb,
  pingRequest,
  recordSessionStatus,
  resolveDbPath,
  sendPing,
  setNotifyUrl,
  startSession,
} from "../src/core";
import { handleHook } from "../src/hooks";
import { tamJson, tempRepo } from "./helpers";

interface Got {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

describe("phone pings", () => {
  let server: Server;
  let base: string;
  let got: Got[];
  let db: Db;
  beforeEach(async () => {
    got = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        got.push({ url: req.url ?? "", headers: req.headers, body });
        res.end("ok");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    db = openDb(":memory:");
  });
  afterEach(() => {
    server.close();
    db.close();
  });
  const arrived = async (n: number) => {
    for (let i = 0; i < 100 && got.length < n; i++) await new Promise((r) => setTimeout(r, 50));
    return got;
  };

  it("is off until a URL is set", () => {
    expect(notifyUrl(db)).toBeUndefined();
    expect(sendPing(db, { kind: "test", taskId: 1, title: "t", message: "m" })).toBe(false);
    expect(() => setNotifyUrl(db, "ftp://x")).toThrow(/https/);
    expect(() => setNotifyUrl(db, "nope")).toThrow(/not a URL/);
  });

  it("pings once when an agent starts needing you", async () => {
    setNotifyUrl(db, `${base}/hook`);
    const t = createTask(db, { goalId: createGoal(db, { title: "g" }).id, title: "Login" });
    const s = startSession(db, { taskId: t.id, cwd: "/r" });
    recordSessionStatus(db, s.id, "working");
    handleHook(db, s.id, "PermissionRequest", { tool_name: "Bash" });
    handleHook(db, s.id, "Notification", { notification_type: "permission_prompt" }); // still waiting
    const [first] = await arrived(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(got).toHaveLength(1);
    expect(first?.url).toBe("/hook");
    expect(JSON.parse(first?.body ?? "")).toMatchObject({
      kind: "needs-you",
      taskId: t.id,
      text: "tandem #1: Login: The agent wants permission to use Bash.",
      open: "tandem open 1",
    });
  });

  it("speaks ntfy's format to ntfy", () => {
    const r = pingRequest("https://ntfy.sh/my-topic", {
      kind: "needs-you",
      taskId: 3,
      title: "Café menu",
      message: "The agent is waiting for you.",
    });
    expect(r.headers).toMatchObject({
      Title: "tandem #3: Caf? menu",
      Priority: "high",
      Tags: "warning",
    });
    expect(r.body).toBe("The agent is waiting for you.\nOpen it: tandem open 3");
  });
});

describe("tandem notify", () => {
  let repo: ReturnType<typeof tempRepo>;
  beforeEach(() => {
    repo = tempRepo();
  });
  afterEach(() => repo.cleanup());

  it("stores the URL in the repo's tam database and turns it off", () => {
    expect(tamJson(repo.dir, ["notify"]).data).toEqual({ url: null, sent: false });
    expect(tamJson(repo.dir, ["notify", "https://ntfy.sh/t"]).data.url).toBe("https://ntfy.sh/t");
    const db = openDb(resolveDbPath(repo.dir));
    expect(notifyUrl(db)).toBe("https://ntfy.sh/t");
    db.close();
    expect(tamJson(repo.dir, ["notify", "--off"]).data.url).toBeNull();
  });
});
