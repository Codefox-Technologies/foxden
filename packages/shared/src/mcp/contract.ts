/**
 * A client caches `tools/list` until it reconnects, and the POST-only transport cannot tell it to refetch. So the
 * cached list must stay callable:
 * 1. A tool goes only when something better does its job: its name stays answered (`McpServerOptions.gone`), and
 * its row leaves the recorded contract by hand.
 * 2. Only add to an input schema: a new parameter is optional, an old one stays.
 * 3. Say what must reach the model in the tool RESULT, which is never cached.
 * 4. Answer an unknown name with `unknownToolMessage`.
 * Change `mcp-contract.json` by hand with the tool, in the same pull request; no test compares the two. Cape also
 * reads each tool's `role` from it, and refuses a tool with no row. No imports.
 */

/**
 * Usually a tool list cached before a deploy, so it says how to refresh one. A `gone` name is answered with what
 * does its job now.
 */
export function unknownToolMessage(name: string, gone?: Readonly<Record<string, string>>): string {
  if (gone && Object.hasOwn(gone, name)) return `${name} is gone. ${gone[name]}`;
  return (
    `Unknown tool: ${name.slice(0, 64)}. This server's tools may have changed since the session connected; ` +
    "reconnect the MCP server (or start a new session) to refresh the tool list."
  );
}

/** For a tool that went because Foxden Admin does its job for every app: `adminDoes("invite_person")`. */
export const adminDoes = (...tools: string[]): string => `Foxden Admin does this for every app now: use ${tools.map((t) => `admin_${t}`).join(" or ")}.`;
