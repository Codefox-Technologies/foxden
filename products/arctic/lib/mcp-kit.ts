import "server-only";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import type { SessionCtx } from "./auth";
import { getCalendarConnection, type CalendarConnection } from "./db";
import { appBase } from "./deployment";
import { listMembers } from "./members";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult } from "./mcp-server";

/**
 * What the three tool modules (`mcp-tools.ts`, `mcp-settings.ts`,
 * `mcp-members.ts`) share: the result shapes, the handler type, and the one
 * admin gate. Kept apart from `mcp-server.ts`, which is pure protocol and must
 * stay importable without a database.
 */

export type Handler = (ctx: McpAuthCtx, args: Record<string, unknown>) => Promise<McpToolResult>;

export const jsonResult = (payload: unknown): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(payload) }],
});

/** A refusal. The message must say what to do next — which tool, which value. */
export const errorResult = (message: string): McpToolResult => ({
  content: [{ type: "text", text: message }],
  isError: true,
});

// ---- Who is asking -----------------------------------------------------------
//
// Membership as the database has it RIGHT NOW, never a role carried on the
// caller's context: a demoted admin stops being one here at the same moment
// they stop being one in the browser. One read per call.

export interface CallerAccess {
  /** Active admin as of this call. */
  admin: boolean;
  /** The member row exists and is switched off. */
  inactive: boolean;
}

/**
 * The caller's access, read once. With no member rows at all (DATABASE_URL
 * unset — the demo install, where `lib/db.ts` degrades to memory) the token's
 * snapshot is the only answer there is.
 */
export async function callerAccess(ctx: McpAuthCtx): Promise<CallerAccess> {
  const member = (await listMembers(ctx.orgId)).find((m) => m.id === ctx.userId) ?? null;
  if (!member) return { admin: ctx.role === "admin", inactive: false };
  return {
    admin: member.status === "active" && member.role === "admin",
    inactive: member.status !== "active",
  };
}

/**
 * The refusal for an admin-only action, or null to proceed. `action` completes
 * "Only an organization admin can …" — e.g. "change install configuration".
 * Neither refusal can be cured by retrying, and both say so.
 */
export async function adminRefusal(ctx: McpAuthCtx, action: string): Promise<string | null> {
  const access = await callerAccess(ctx);
  if (access.inactive) {
    return (
      `Your account is no longer active, so it cannot ${action}. ` +
      "Retrying will not help: a manager has to reactivate it first."
    );
  }
  if (!access.admin) {
    return (
      `Only a manager can ${action}. You are signed in as ${ctx.email} (member). ` +
      "Retrying will not help: ask one of the organization's managers to do it."
    );
  }
  return null;
}

export type CalendarRead =
  | { ok: true; connection: CalendarConnection | null }
  | { ok: false; error: string };

/**
 * The caller's calendar connection, telling "none connected" apart from "the
 * database did not answer". Folding the second into the first (`.catch(() =>
 * null)`) told an agent the user had no calendar — a confident wrong answer it
 * would then repeat to the user — when a retry a moment later would have read it.
 */
export async function readMyCalendar(ctx: McpAuthCtx): Promise<CalendarRead> {
  try {
    return { ok: true, connection: await getCalendarConnection(ctx.userId) };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      error:
        `Could not read your calendar connection (${why.slice(0, 120)}). This is a temporary ` +
        "storage failure, not a missing calendar; nothing was changed, so it is safe to retry in a moment.",
    };
  }
}

// ---- Running a route's own rules -------------------------------------------
//
// Where a screen's rules live in a route handler, they were moved into a lib
// function that takes the session and the request (lib/*-handlers.ts,
// lib/bot-connect.ts, the Sidecar features' route modules), so a tool runs the
// very code the button runs. These three build that request, the session, and
// turn the route's answer into a tool result.

/** The session a route handler would have resolved for this caller. */
export const sessionOf = (ctx: McpAuthCtx): SessionCtx => ({
  userId: ctx.userId,
  orgId: ctx.orgId,
  role: ctx.role,
  email: ctx.email,
});

/**
 * The request a browser would have sent: JSON body, query string, and this
 * install's own Origin (so a same-origin check reads it as the app's own).
 */
export function routeRequest(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options: { body?: unknown; query?: Record<string, string | undefined> } = {},
): Request {
  const base = appBase() || "http://arctic.internal";
  const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
  for (const [k, v] of Object.entries(options.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", origin: new URL(base).origin },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

/** What a refusal's status means for the next step, so the agent knows whether to retry. */
function nextStepFor(status: number): string {
  if (status === 401 || status === 403) return " Retrying will not help.";
  if (status === 404) return " Check the id; retrying the same one will not help.";
  if (status === 400 || status === 422) return " Nothing was changed; fix the arguments and call again.";
  if (status === 409) return " Nothing was changed.";
  if (status >= 500) return " This is usually temporary: retry in a moment.";
  return "";
}

/**
 * A route's answer as a tool result: its JSON (or text) on success; on a
 * refusal the route's own sentence, the status, and what to do next.
 */
export async function fromRoute(res: Response, opts: { untrusted?: boolean } = {}): Promise<McpToolResult> {
  const text = res.status === 204 ? "" : await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : { ok: true };
  } catch {
    /* plain text, kept as it is */
  }
  if (!res.ok) {
    const message =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : typeof body === "string" && body
          ? body
          : "Refused";
    return errorResult(`${message.replace(/\.?$/, ".")} (HTTP ${res.status}.)${nextStepFor(res.status)}`);
  }
  const result = jsonResult(body);
  return opts.untrusted ? withUntrustedNote(result) : result;
}
