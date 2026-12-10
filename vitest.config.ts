import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // never read or write the developer's real ~/.config/baton (skills, flows)
    // shared CI runners (macOS especially) start tmux and node several times slower
    testTimeout: process.env.CI ? 30_000 : 5_000,
    env: {
      TAM_CONFIG_DIR: join(tmpdir(), `baton-test-config-${process.pid}`),
      TAM_AUTO_LAND: "0", // tests that want it turn it on
    },
  },
});
