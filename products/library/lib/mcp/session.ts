import { getDb } from "@/lib/db/client";
import { derivedSessionId, ownSession, recordNamedSession } from "@/lib/ai-sessions/register";
import { sessionHref } from "@/lib/ai-sessions/words";
import type { McpCtx } from "./auth";
import { appUrl, json, KEY_REFUSED, keyDescription, keyOf, refuse, type Tool } from "./answer";

/**
 * The explicit AI session handle (design §6.4). An AI session is what
 * `revert_ai_session` undoes as one. A client on the MCP revision of 2026-07-28 has no `initialize` and no
 * `Mcp-Session-Id`, so without this all its writes on one key fall into the key's idle run, and two tasks
 * running at once on it would revert together. That revision's answer is a handle the server mints and
 * the agent passes as an ordinary argument: `start_ai_session` mints one, and each write that records a
 * session takes it as `session_id`. Leaving it out keeps today's behaviour (the `Mcp-Session-Id` an older
 * client got at `initialize`, else the idle run).
 *
 * A handle is honoured only from the credential it belongs to, as `Mcp-Session-Id` is (`ownSession`). It is
 * derived from the credential and the call's idempotency key, so a retry, or an agent that lost the id,
 * gets the same session back by sending the same key.
 */

/** The writes that record their AI session, and so take `session_id`. A new one of those is added here. */
export const SESSION_WRITES = ["save_page", "edit_page", "move_page", "merge_pages", "propose_edit", "comment", "link_pages", "unlink_pages", "create_space", "prepare_room", "mark_rendition"] as const;

const SESSION_ARG = {
  type: "string",
  description: "The AI session this write belongs to: the session_id start_ai_session gave. Leave it out to join this connection's current session.",
};

export const startAiSessionTool: Tool = {
  def: {
    name: "start_ai_session",
    title: "Start an AI session",
    description:
      `Start an AI session for one task and get its session_id. Pass it as session_id on each of the task's writes (${SESSION_WRITES.join(", ")}), ` +
      "so revert_ai_session undoes exactly that task, even with other tasks running on this connection. Without it, writes join the connection's current session. " +
      "A session_id does not expire and works only on this connection. Name the task in idempotency_key: the same key gives the same session back.",
    inputSchema: {
      type: "object",
      properties: { idempotency_key: { type: "string", description: `${keyDescription} The same key returns the same session.` } },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const id = sessionIdFor(ctx, key);
    await recordNamedSession(getDb(), id, { ...who(ctx), client: ctx.client ?? "A key" });
    return json({
      session_id: id,
      url: appUrl(sessionHref(id)),
      message: `Pass session_id "${id}" on this task's writes; revert_ai_session with it undoes them as one.`,
    });
  },
};

const who = (ctx: McpCtx) => ({ organisationId: ctx.user.organisationId, userId: ctx.user.id, keyRef: ctx.keyRef });

/** The `mcs_` id one credential's key names: the same every time, and another credential's never. */
const sessionIdFor = (ctx: McpCtx, key: string): string => derivedSessionId([ctx.user.organisationId, ctx.user.id, ctx.keyRef, key]);

/** A write that takes `session_id`: listed with it, and run in the session it names when that is the caller's own. */
function withSessionHandle(tool: Tool): Tool {
  const schema = tool.def.inputSchema as { properties?: Record<string, unknown> };
  return {
    def: { ...tool.def, inputSchema: { ...tool.def.inputSchema, properties: { ...schema.properties, session_id: SESSION_ARG } } },
    handler: async (ctx, args) => {
      const { session_id: sent, ...rest } = args;
      if (sent === undefined || sent === null) return tool.handler(ctx, rest);
      if (typeof sent !== "string" || !(await ownSession(getDb(), who(ctx), sent))) {
        return refuse("unknown-session", "session_id is not an AI session of this connection.");
      }
      return tool.handler({ ...ctx, sessionId: sent }, rest);
    },
  };
}

/** The toolset with `session_id` on every write in `SESSION_WRITES`. */
export function withSessionHandles(tools: Tool[]): Tool[] {
  const writes = new Set<string>(SESSION_WRITES);
  return tools.map((t) => (writes.has(t.def.name) ? withSessionHandle(t) : t));
}
