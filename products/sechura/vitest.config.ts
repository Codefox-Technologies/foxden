import path from "node:path";
import { defineConfig } from "vitest/config";

// `packages/shared` is a symlink whose imports resolve from its REAL path, so its peers are pinned to this
// app's copies.
export const alias = {
  "@": path.resolve(__dirname),
  "@codefox/shared": path.resolve(__dirname, "packages/shared/src"),
  zod: path.resolve(__dirname, "node_modules/zod"),
  "drizzle-orm": path.resolve(__dirname, "node_modules/drizzle-orm"),
  nanoid: path.resolve(__dirname, "node_modules/nanoid"),
  // shared auth/password.ts imports argon2 through the same symlink.
  "@node-rs/argon2": path.resolve(__dirname, "node_modules/@node-rs/argon2"),
  react: path.resolve(__dirname, "node_modules/react"),
  "react-dom": path.resolve(__dirname, "node_modules/react-dom"),
  next: path.resolve(__dirname, "node_modules/next"),
};

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "components/**/*.test.tsx"],
    exclude: ["**/*.int.test.ts", "**/node_modules/**"],
    environment: "node",
  },
  resolve: { alias },
});
