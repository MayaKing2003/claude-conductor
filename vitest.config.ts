import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // never read or write the developer's real ~/.config/baton (skills, flows)
    // tmux tests slow down a lot while the end-to-end agent tests load the machine, and
    // shared CI runners (macOS especially) are slower still
    testTimeout: process.env.CI ? 30_000 : 15_000,
    env: {
      TAM_CONFIG_DIR: join(tmpdir(), `baton-test-config-${process.pid}`),
      TAM_AUTO_LAND: "0", // tests that want it turn it on
    },
  },
});
