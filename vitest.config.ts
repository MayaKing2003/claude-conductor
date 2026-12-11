import { defineConfig } from "vitest/config";

const RELIABILITY = "test/reliability.test.ts";

const shared = {
  // a private config folder per test file, never the developer's real ~/.config/tandem
  setupFiles: ["test/setup.ts"],
  // tmux tests slow down a lot while the end-to-end agent tests load the machine, and
  // shared CI runners (macOS especially) are slower still
  testTimeout: process.env.CI ? 30_000 : 15_000,
  env: {
    TAM_AUTO_LAND: "0", // tests that want it turn it on
  },
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...shared,
          name: "unit",
          include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
          exclude: [RELIABILITY],
        },
      },
      {
        // timing measurements: run alone, after everything else, so other tests don't load
        // the machine while they're measured
        test: {
          ...shared,
          name: "reliability",
          include: [RELIABILITY],
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
