// Phone pings: when an agent starts needing you or a subtask hands back, POST a short
// message to a URL you chose (an ntfy.sh topic, or any webhook). Off until you run
// `tandem notify <url>`. Sending happens in a detached process, so a slow or unreachable
// server never holds up the agent's hook.
import { spawn } from "node:child_process";
import type { Db } from "./db";
import { TamError } from "./errors";

export function getSetting(db: Db, key: string): string | undefined {
  const r = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return r?.value;
}

export function setSetting(db: Db, key: string, value: string | null): void {
  if (value === null) db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  else {
    db.prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
  }
}

const URL_KEY = "notify.url";

export function notifyUrl(db: Db): string | undefined {
  return process.env.TAM_NOTIFY_URL || getSetting(db, URL_KEY);
}

export function setNotifyUrl(db: Db, url: string | null): void {
  if (url !== null) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new TamError(
        "INVALID_INPUT",
        `not a URL: ${url}`,
        "e.g. https://ntfy.sh/my-tandem-topic",
      );
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      throw new TamError("INVALID_INPUT", "the URL must start with https:// or http://");
    }
  }
  setSetting(db, URL_KEY, url);
}

export type PingKind = "needs-you" | "handoff" | "flow" | "test";

export interface Ping {
  kind: PingKind;
  taskId: number;
  title: string;
  message: string;
}

/** ntfy takes a plain-text body with headers; anything else gets JSON. */
export function pingRequest(
  url: string,
  p: Ping,
): { headers: Record<string, string>; body: string } {
  const head = `tandem #${p.taskId}: ${p.title}`;
  if (/(^|\.)ntfy\.sh$/.test(new URL(url).hostname) || url.includes("/ntfy/")) {
    return {
      headers: {
        Title: head.replace(/[^\x20-\x7e]/g, "?"), // header values must be ASCII
        Tags: p.kind === "needs-you" ? "warning" : "white_check_mark",
        Priority: p.kind === "needs-you" ? "high" : "default",
      },
      body: `${p.message}\nOpen it: tandem open ${p.taskId}`,
    };
  }
  return {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...p, text: `${head}: ${p.message}`, open: `tandem open ${p.taskId}` }),
  };
}

const SENDER = `
const { url, headers, body } = JSON.parse(process.env.TAM_PING);
fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(10000) })
  .catch(() => {}).finally(() => process.exit(0));`;

/** Send in the background. Returns whether a ping was sent (a URL is configured). */
export function sendPing(db: Db, p: Ping): boolean {
  const url = notifyUrl(db);
  if (!url) return false;
  const req = pingRequest(url, p);
  const child = spawn(process.execPath, ["-e", SENDER], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, TAM_PING: JSON.stringify({ url, ...req }) },
  });
  child.unref();
  return true;
}
