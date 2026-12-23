import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // `@` into src and `@brand/*`, with react and next pinned to this app's copies: a test that renders a page
      // loads the suite controls from `@brand/react/controls`.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
        // Fennec's integration run never aliased the shared peers (see `peers`).
        peers: [],
      }),
      // `server-only` resolves to its client entry outside Next's bundler and throws on import.
      "server-only": fileURLToPath(
        new URL("./packages/shared/src/testing/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    // A fixture: the product has no default clock, and the tests were written on this one.
    env: { BUSINESS_TIMEZONE: "Asia/Dubai", PHONE_REGION: "AE" },
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    fileParallelism: false,
  },
});
