import "server-only";
import { errorResult, jsonResult, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import type { SessionCtx } from "./auth";
import { getCalendarConnection, type CalendarConnection } from "./db";
import { appBase } from "./deployment";
import { listMembers } from "./members";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult } from "./mcp-server";

/** Shared by the tool modules. Kept apart from `mcp-server.ts`, which must stay importable without a database. */

export type Handler = (ctx: McpAuthCtx, args: Record<string, unknown>) => Promise<McpToolResult>;

export { errorResult, jsonResult };

// As the database has it right now, never a role carried on the caller's context: a demoted admin stops being
// one here at the same moment as in the browser.

export interface CallerAccess {
  admin: boolean;
  /** The member row exists and is switched off. */
  inactive: boolean;
}

/** With no member rows at all (DATABASE_URL unset) the token's snapshot is the only answer there is. */
export async function callerAccess(ctx: McpAuthCtx): Promise<CallerAccess> {
  const member = (await listMembers(ctx.orgId)).find((m) => m.id === ctx.userId) ?? null;
  if (!member) return { admin: ctx.role === "admin", inactive: false };
  return {
    admin: member.status === "active" && member.role === "admin",
    inactive: member.status !== "active",
  };
}

/**
 * Null to proceed. `action` completes "Only an organization admin can …". Neither refusal can be cured by
 * retrying, and both say so.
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
 * Tells "none connected" from "the database did not answer": folding the second into the first would tell an
 * agent the user has no calendar.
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

// A tool runs the code the button runs, through the route's own function; these build its session and request
// and read its answer.

export const sessionOf = (ctx: McpAuthCtx): SessionCtx => ({
  userId: ctx.userId,
  orgId: ctx.orgId,
  role: ctx.role,
  email: ctx.email,
});

/** Carries this install's own Origin, so a same-origin check passes. */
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

function nextStepFor(status: number): string {
  if (status === 401 || status === 403) return " Retrying will not help.";
  if (status === 404) return " Check the id; retrying the same one will not help.";
  if (status === 400 || status === 422) return " Nothing was changed; fix the arguments and call again.";
  if (status === 409) return " Nothing was changed.";
  if (status >= 500) return " This is usually temporary: retry in a moment.";
  return "";
}

/** A refusal gives the route's own sentence, the status, and what to do next. */
export async function fromRoute(res: Response, opts: { untrusted?: boolean } = {}): Promise<McpToolResult> {
  const text = res.status === 204 ? "" : await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : { ok: true };
  } catch {
    /* Plain text, kept as it is. */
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
