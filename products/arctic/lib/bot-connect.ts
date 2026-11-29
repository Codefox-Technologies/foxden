import { NextResponse } from "next/server";
import type { SessionCtx } from "./auth";
import { botOperatorRefusal } from "./bot-operator";
import { installWideRefusal } from "./playground-limits";
import { primaryBotServiceUrl } from "./bot/fleet";
import { botServiceSecret } from "./deployment";
import { listMembers } from "./members";
import { configValueIssue } from "./app-config-core";

/**
 * The Connect page's rules, shared by its route (app/api/connect) and the
 * notetaker-account MCP tools (lib/mcp-workspace.ts).
 *
 * Proxy between the app's Connect page and the bot-service Connect endpoints.
 * Keeps BOT_SERVICE_SECRET server-side; the browser never sees it. The live
 * browser stream itself (noVNC) is proxied separately by nginx at /bot-connect/.
 *
 * Targets the primary instance: signing the bot's Google account in once there,
 * its profile is copied to the rest of the fleet (see lib/bot/fleet.ts).
 */

function service(): { url: string; secret?: string } | null {
  const url = primaryBotServiceUrl();
  if (!url) return null;
  return { url, secret: botServiceSecret() };
}

function headers(secret?: string): HeadersInit {
  return { "Content-Type": "application/json", ...(secret ? { "X-Bot-Secret": secret } : {}) };
}

/** GET → connect status (active / connected / noVnc port). */
export async function connectStatusRoute(ctx: SessionCtx): Promise<Response> {
  // The playground (lib/playground.ts): the notetaker's sign-in state is the
  // operators' business, not every workspace's. Unchanged elsewhere.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  const svc = service();
  if (!svc) return NextResponse.json({ error: "Self-hosted bot not configured" }, { status: 400 });
  try {
    const r = await fetch(`${svc.url}/connect/status`, { headers: headers(svc.secret), cache: "no-store" });
    const status = await r.json();
    // The full status names the notetaker's account emails and 2FA state: a manager's to read, as POST is theirs to
    // drive. A member still needs to know whether the notetaker is signed in (New meeting warns, a refused Meet
    // call says who can fix it), so they get those three answers and nothing else.
    if (ctx.role !== "admin") {
      return NextResponse.json(
        {
          code: "managers_only",
          error: "Only a manager can connect the notetaker.",
          connected: Boolean(status?.connected),
          zoomConnected: Boolean(status?.zoomConnected),
          teamsConnected: Boolean(status?.teamsConnected),
        },
        { status: r.ok ? 403 : r.status },
      );
    }
    return NextResponse.json(status, { status: r.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "bot-service unreachable" },
      { status: 502 }
    );
  }
}

/**
 * POST → drive the login session.
 *   { action: "start", account?, email?, password?, remember?, allowMember? }
 *       Opens the bot's browser for `account`. With an email (and password) the
 *       bot signs itself in, and the live browser is only shown if the provider
 *       asks for a person. A second start on the open session is a new attempt.
 *   { action: "code", code }  types a one-time code into the waiting sign-in.
 *   { action: "stop" }        closes the browser, keeping whatever signed in.
 *
 * The password passes through to the bot-service and is not stored here; the
 * page saves it to Settings → Install itself, and only after the sign-in
 * worked and the admin asked it to.
 */
export async function connectActionRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (ctx.role !== "admin") return NextResponse.json({ error: "Managers only" }, { status: 403 });
  const operator = await botOperatorRefusal(ctx);
  if (operator) return NextResponse.json({ code: "operator_only", error: operator }, { status: 403 });
  const svc = service();
  if (!svc) return NextResponse.json({ error: "Self-hosted bot not configured" }, { status: 400 });

  let body: Record<string, unknown> = {};
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    /* no body */
  }
  const action = body.action;
  if (action !== "start" && action !== "stop" && action !== "code") {
    return NextResponse.json({ error: "action must be 'start', 'code' or 'stop'" }, { status: 400 });
  }
  const account = body.account === "zoom" || body.account === "teams" ? body.account : undefined;

  let payload: Record<string, unknown> = {};
  if (action === "start") {
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "That doesn't look like an email address." }, { status: 400 });
    }
    // The notetaker should never be somebody: a colleague's own account puts
    // their mailbox and Drive on this box and their name in every meeting.
    // Asked once, so a deliberate choice (a shared bot user that also signs
    // in here) still goes through.
    if (email && body.allowMember !== true) {
      const member = (await listMembers(ctx.orgId)).find((m) => m.email.toLowerCase() === email.toLowerCase());
      if (member) {
        const own = member.id === ctx.userId;
        return NextResponse.json(
          {
            code: "member_account",
            error: own
              ? "That's your own account. The notetaker should have its own, like notetaker@your-company.com."
              : `That's ${member.name || member.email}'s own account. The notetaker should have its own, like notetaker@your-company.com.`,
          },
          { status: 409 },
        );
      }
    }
    const totpSecret = typeof body.totpSecret === "string" ? body.totpSecret.trim() : "";
    if (totpSecret) {
      const issue = configValueIssue("BOT_GOOGLE_TOTP_SECRET", totpSecret);
      if (issue) return NextResponse.json({ error: issue, field: "totpSecret" }, { status: 400 });
    }
    payload = {
      ...(account ? { account } : {}),
      ...(email ? { email } : {}),
      ...(typeof body.password === "string" && body.password ? { password: body.password } : {}),
      ...(totpSecret ? { totpSecret } : {}),
      remember: body.remember === true,
    };
  } else if (action === "code") {
    payload = { code: typeof body.code === "string" ? body.code : "" };
  }

  try {
    const r = await fetch(`${svc.url}/connect/${action}`, {
      method: "POST",
      headers: headers(svc.secret),
      // Always a JSON object: Fastify rejects an empty body when Content-Type
      // is application/json (FST_ERR_CTP_EMPTY_JSON_BODY).
      body: JSON.stringify(payload),
    });
    return NextResponse.json(await r.json(), { status: r.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "bot-service unreachable" },
      { status: 502 }
    );
  }
}
