import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("standalone MCP runtime", () => {
  // Spawns a real node --import tsx, which compiles the whole runtime module
  // graph. ~1.5s alone, comfortably past vitest's 5s default when 85 other
  // files are running beside it -- it reddened CI at random until this.
  it("imports under plain Node without Next.js server-only aliases", { timeout: 60_000 }, () => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--eval",
        'import("./src/mcp/runtime.ts").then(() => console.log("mcp_runtime_import_ok"))',
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          ...process.env,
          DATABASE_URL: "postgres://user:pass@127.0.0.1:9/db",
          APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("mcp_runtime_import_ok");
  });
});
