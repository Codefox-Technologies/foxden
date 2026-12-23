import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // `@` into src and `@brand/*`, with the brand suite's react and next pinned to this app's copies, by
      // prefix, which covers the JSX runtime and next/link.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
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
    // The extension is plain browser JS with no build step, but its pure field-classifiers are testable.
    include: ["src/**/*.test.ts", "extension/**/*.test.ts"],
  },
});
