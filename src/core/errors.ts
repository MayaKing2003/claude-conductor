// One error shape for every interface: the CLI prints it (or emits it as JSON), the MCP
// server returns it as a tool error, hooks log it.
import { ZodError } from "zod";

export const ERROR_CODES = [
  "NOT_FOUND",
  "INVALID_INPUT",
  "CONFLICT",
  "HAS_CHILDREN",
  "NOT_OPEN",
  "NO_PARENT",
  "NOT_A_REPO",
  "LIMIT",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class TamError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** Suggested next step for the user or agent. */
    readonly hint?: string,
  ) {
    super(message);
    this.name = "TamError";
  }

  toJSON(): { code: ErrorCode; message: string; hint?: string } {
    return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}) };
  }
}

/** Normalize anything thrown into a TamError. */
export function toTamError(err: unknown): TamError {
  if (err instanceof TamError) return err;
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
    return new TamError("INVALID_INPUT", issues.join("; "));
  }
  const message = err instanceof Error ? err.message : String(err);
  return new TamError("INTERNAL", message);
}
