import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig } from "vitest/config";

const dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Several files share the fixture repository's decision log; run them one at a time.
    fileParallelism: false,
    // Points paths.ts's REPO_ROOT at the test fixture repo for the whole run, BEFORE any test
    // file's top-level imports execute - this is what lets resolveRepoPath()'s tests exercise
    // real traversal/symlink/blocklist behavior without touching the actual project repo.
    env: {
      AIDLC_REVIEWER_REPO_ROOT: path.join(dirname, "test", "fixtures", "repo"),
      // Tests must never read a developer's real credential from the macOS Keychain.
      AIDLC_REVIEWER_DISABLE_KEYCHAIN: "1",
    },
  },
});
