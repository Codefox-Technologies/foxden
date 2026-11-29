import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // The suite's symlink-alias preset: `@` into src and `@brand/*`, both
      // this tsconfig's paths (components/ui.tsx re-exports the suite
      // controls from @brand/react/controls), with the brand suite's react
      // and next pinned to this app's copies, by prefix, which covers the
      // JSX runtime and next/link.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
      }),
      // `server-only` resolves to its client entry outside Next's bundler and
      // throws on import. The inert stub is shared (packages/shared/src/
      // testing/server-only.ts, through the committed symlink); the
      // integration config points at the same file.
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
    // The extension is plain browser JS with no build step, but its pure
    // field-classifiers are testable.
    include: ["src/**/*.test.ts", "extension/**/*.test.ts"],
  },
});
