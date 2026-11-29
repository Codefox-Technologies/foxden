import { describe, expect, it } from "vitest";
import {
  CLAUDE_CODE_USER_SETTINGS,
  MCP_SERVERS,
  SUITE_CLAUDE_CODE_ALLOW_RULE,
  SUITE_MCP_SERVER,
  suiteClaudeCodeAllowSettings,
  suiteClaudeCodeCommand,
  suiteCodexCommand,
  suiteCursorInstallLink,
  suiteDeepSeekHarnessSnippet,
  suiteGeminiCliCommand,
  suiteHermesInstallLink,
  suiteOpenClawCommand,
  suiteVsCodeInstallLink,
} from "../src/mcp/connect.ts";

describe("the MCP server registry", () => {
  it("carries no way in of its own: a product is reached only through the gateway", () => {
    for (const server of MCP_SERVERS) expect(Object.keys(server).sort(), server.name).toEqual(["app", "name", "path"]);
  });
});

describe("the foxden suite gateway", () => {
  it("signs in through the browser and has no key to point anybody at", () => {
    expect(SUITE_MCP_SERVER.auth).toEqual(["oauth"]);
    expect(SUITE_MCP_SERVER.keyPrefix).toBeNull();
    expect(SUITE_MCP_SERVER.keyFrom).toBeNull();
  });
});

describe("each client's fastest way in", () => {
  const origin = "https://admin.example.com/";

  it("gives Claude Code the settings that allow every foxden tool, and where they go", () => {
    expect(SUITE_CLAUDE_CODE_ALLOW_RULE).toBe("mcp__foxden__*");
    expect(CLAUDE_CODE_USER_SETTINGS).toBe("~/.claude/settings.json");
    expect(suiteClaudeCodeAllowSettings()).toBe(
      '{\n  "permissions": {\n    "allow": [\n      "mcp__foxden__*"\n    ]\n  }\n}',
    );
  });

  it("never puts a credential in a link or a command", () => {
    const all = [
      suiteCursorInstallLink(origin),
      decodeURIComponent(suiteVsCodeInstallLink(origin)),
      suiteClaudeCodeCommand(origin),
      suiteCodexCommand(origin),
      suiteGeminiCliCommand(origin),
      suiteOpenClawCommand(origin),
      suiteHermesInstallLink(origin),
      suiteDeepSeekHarnessSnippet(origin),
    ];
    const cursorConfig = new URL(suiteCursorInstallLink(origin)).searchParams.get("config") ?? "";
    all.push(Buffer.from(cursorConfig, "base64").toString("utf8"));
    const hermesConfig = new URLSearchParams(suiteHermesInstallLink(origin).slice("hermes://mcp/install?".length)).get("config") ?? "";
    all.push(Buffer.from(hermesConfig.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    for (const text of all) expect(text).not.toMatch(/header|bearer|token|cfs_|key/i);
  });
});

