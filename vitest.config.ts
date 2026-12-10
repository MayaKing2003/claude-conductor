import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // never read or write the developer's real ~/.config/baton (skills, flows)
    env: { TAM_CONFIG_DIR: join(tmpdir(), `baton-test-config-${process.pid}`) },
  },
});
