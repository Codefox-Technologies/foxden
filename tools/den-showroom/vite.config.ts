import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The showroom imports the REAL packages/brand components and stylesheets.
 *
 * Two traps from AGENTS.md apply. A brand file resolves its imports from its
 * real path, which has no node_modules of its own, so React is pinned to this
 * app's copy (`dedupe`). And three components import `next/link` or
 * `next/navigation`; here those are a hash router of a dozen lines
 * (`src/stubs/`), so the showroom needs no Next.
 */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      // The library this app shows, reached from tools/ (it is never inside
      // packages/brand, so no product's typecheck or build walks into it).
      "@brand": here("../../packages/brand"),
      "next/link": here("src/stubs/next-link.tsx"),
      "next/navigation": here("src/stubs/next-navigation.ts"),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 3031,
    strictPort: true,
    // Extra host names the dev server answers to, comma-separated (a team box reached by name over a VPN).
    allowedHosts: (process.env.SHOWROOM_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    // packages/brand (the components, css, dist, assets) and packages/shared
    // (the formatters Avatar and Rail import).
    fs: { allow: [here("../../packages/brand"), here("../../packages/shared"), here(".")] },
  },
});
