import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const CORE_BUDGET_BYTES = 15 * 1024;

describe("core bundle budget", () => {
  it("keeps the browser bundle under 15 KB gzip", async () => {
    const result = await build({
      absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
      entryPoints: ["src/index.ts"],
      bundle: true,
      external: ["zod"],
      format: "esm",
      metafile: true,
      minify: true,
      platform: "browser",
      write: false,
    });

    expect(result.outputFiles).toHaveLength(1);
    expect(gzipSync(result.outputFiles[0].contents).byteLength).toBeLessThanOrEqual(CORE_BUDGET_BYTES);
  });
});
