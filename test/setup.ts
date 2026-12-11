// Each test file gets its own Tandem config folder, so files running in parallel never
// see each other's settings, skills, or bug log (and never the developer's real one).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TAM_CONFIG_DIR = mkdtempSync(join(tmpdir(), "tandem-test-config-"));
