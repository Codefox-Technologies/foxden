import { fileURLToPath } from "node:url";

const config = {
  plugins: {
    "@tailwindcss/postcss": {},
    // After Tailwind, so its arbitrary values are rewritten too. An absolute
    // path: Next resolves a plugin name from the app, Turbopack from its own
    // build directory, and only an absolute one means the same file to both.
    [fileURLToPath(new URL("./postcss-rem.cjs", import.meta.url))]: {},
  },
};

export default config;
