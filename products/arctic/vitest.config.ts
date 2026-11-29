import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

// Unit tests, and the store's tests against a real Postgres (tests/pg.ts).
export default defineConfig({
  // tsconfig's `jsx: "preserve"` is for Next; component tests compile JSX
  // themselves, with the same automatic runtime Next uses.
  esbuild: { jsx: "automatic" },
  resolve: {
    // The suite's symlink-alias preset. `@` stays the product root, as
    // tsconfig maps it (../auth imports @/auth.config); `@brand/*` is this tsconfig's path; the shared
    // peers this app installs (next-auth, @node-rs/argon2, jose, zod) and
    // the brand suite's react are pinned to this app's copies.
    alias: symlinkAliases({
      dir: fileURLToPath(new URL(".", import.meta.url)),
      brand: true,
    }),
  },
  test: {
    environment: "node",
    // Component tests are .test.tsx and pick jsdom per file
    // (`// @vitest-environment jsdom`); everything else stays on node.
    include: ["lib/**/*.test.ts", "features/**/*.test.ts", "tests/**/*.test.ts", "components/**/*.test.tsx"],
    // Store tests create a Postgres database of their own (tests/pg.ts), some
    // inside a test body. Postgres runs CREATE DATABASE one at a time, so with
    // every file doing it at once the wait alone can pass the 5s default.
    testTimeout: 20_000,
    // next-auth imports `next/server` without the extension; inlined, vite resolves it (lib/auth-request.test.ts).
    server: { deps: { inline: [/next-auth/] } },
  },
});
