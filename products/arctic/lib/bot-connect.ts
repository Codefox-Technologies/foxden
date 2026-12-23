import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { NextResponse } from "next/server";
import type { SessionCtx } from "./auth";
import { botOperatorRefusal } from "./bot-operator";
import { installWideRefusal } from "./playground-limits";
import { primaryBotServiceUrl } from "./bot/fleet";
import { botServiceSecret } from "./deployment";
import { listMembers } from "./members";
import { configValueIssue } from "./app-config-core";

/**
 * Keeps BOT_SERVICE_SECRET on the server: the browser never sees it. Always the primary instance, whose
 * signed-in profile is copied to the rest of the fleet. nginx proxies the live browser itself at
 * /bot-connect/.
 */

function service(): { url: string; secret?: string } | null {
  const url = primaryBotServiceUrl();
  if (!url) return null;
  return { url, secret: botServiceSecret() };
}

function headers(secret?: string): HeadersInit {
  return { "Content-Type": "application/json", ...(secret ? { "X-Bot-Secret": secret } : {}) };
}

export async function connectStatusRoute(ctx: SessionCtx): Promise<Response> {
  // On the playground the notetaker's sign-in state is the operators' business only.
  const installWide = installWideRefusal(ctx);
  if (installWide) return NextResponse.json({ error: installWide }, { status: 403 });
  const svc = service();
  if (!svc) return NextResponse.json({ error: "Self-hosted bot not configured" }, { status: 400 });
  try {
    const r = await fetch(`${svc.url}/connect/status`, { headers: headers(svc.secret), cache: "no-store" });
    const status = await r.json();
    // The full status names the account emails and 2FA state, so it is for managers. A member gets only what New
    // meeting and a refused Meet call need.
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
 * `start` with an email and password signs the bot in by itself; `code` types a one-time code; `stop` closes
 * the browser and keeps what signed in. The password passes through and is not stored here.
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
  }
  const action = body.action;
  if (action !== "start" && action !== "stop" && action !== "code") {
    return NextResponse.json({ error: "action must be 'start', 'code' or 'stop'" }, { status: 400 });
  }
  const account = body.account === "zoom" || body.account === "teams" ? body.account : undefined;

  let payload: Record<string, unknown> = {};
  if (action === "start") {
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (email && !isEmailAddress(email)) {
      return NextResponse.json({ error: "That doesn't look like an email address." }, { status: 400 });
    }
    // The notetaker should never be a colleague's own account: that puts their mailbox and Drive on this box.
    // Asked once, so a deliberate choice still goes through.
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
      // Always a JSON object: Fastify rejects an empty body with this Content-Type.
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
