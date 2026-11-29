import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // The suite's symlink-alias preset, as the unit config takes it: `@` into
      // src and `@brand/*`, with react and next (and the shared peers) pinned
      // to this app's copies. A test that renders a page (portal-deny-list)
      // loads components/ui.tsx, which re-exports the suite controls from
      // `@brand/react/controls`.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
        // Fennec's integration run never aliased the shared peers (see `peers`).
        peers: [],
      }),
      // `server-only` resolves to its client entry outside Next's bundler and
      // throws on import. Tests that render a server component need it inert.
      // The stub is shared (packages/shared/src/testing/server-only.ts).
      "server-only": fileURLToPath(
        new URL("./packages/shared/src/testing/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    // The tests' business clock is Codefox's, as a fixture: the product no
    // longer defaults to it (Anselm), and the tests were written on it.
    env: { BUSINESS_TIMEZONE: "Asia/Dubai", PHONE_REGION: "AE" },
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    fileParallelism: false,
  },
});
