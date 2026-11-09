import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/core/index";

describe("tam CLI", () => {
  it("prints its version through the bin entry point", () => {
    const out = execFileSync("node", ["bin/tam.mjs", "--version"], { encoding: "utf8" });
    expect(out.trim()).toBe(VERSION);
  });
});
