import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // a private config folder per test file, never the developer's real ~/.config/tandem
    setupFiles: ["test/setup.ts"],
    // tmux tests slow down a lot while the end-to-end agent tests load the machine, and
    // shared CI runners (macOS especially) are slower still
    testTimeout: process.env.CI ? 30_000 : 15_000,
    env: {
      TAM_AUTO_LAND: "0", // tests that want it turn it on
    },
  },
});
