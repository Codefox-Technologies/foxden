import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AI_GATEWAY_TOOLS_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { rateLimiter } from "@/modules/device/rate-limit";
import { completeForApp } from "@/modules/llm/complete";
import { createSuiteKey, listMcpKeys, maySuiteConnect, suiteCallerByKeyId } from "@/modules/mcp-keys/service";
import { ToolCache } from "@/suite-mcp/gateway";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import {
  allowedOrigins,
  askAgentFrom,
  boundedTurns,
  paletteAsk,
  paletteQuery,
  paletteRun,
  paletteWarm,
  type PaletteContext,
  type QueryEvent,
} from "@/suite-mcp/palette";

/**
 * `POST /api/palette`: the smart ⌘K every product draws (`packages/brand/react/palette-codefox.ts`).
 * The browser calls it directly with the person's Admin session cookie (`SameSite=Lax`, so sibling
 * subdomains send it), never through the product's server: Admin stays off every product's request
 * path. CORS answers only the suite's own origins. The work is `suite-mcp/palette.ts`; this route is
 * the door: who is asking, which origin, how often, and how big.
 *
 * The palette acts through the gateway under a `cfs_` key of the person's own, labelled
 * "Command palette" and created on first use, so its calls are audited, parked and directed like
 * any other connection's. Its token is never kept: the row is an identity for the audit, not a
 * credential anybody holds.
 */
export const dynamic = "force-dynamic";

const PALETTE_KEY_LABEL = "Command palette";
const BODY_MAX = 64 * 1024;
const toolCache = new ToolCache();
const limits = {
  // A keystroke is one query; a person typing fast still stays well inside this.
  query: rateLimiter({ limit: 240, windowMs: 60_000 }),
  warm: rateLimiter({ limit: 30, windowMs: 60_000 }),
  run: rateLimiter({ limit: 30, windowMs: 60_000 }),
  ask: rateLimiter({ limit: 30, windowMs: 10 * 60_000 }),
} as const;
type Op = keyof typeof limits;

function corsHeaders(origin: string | null): Record<string, string> {
  const base: Record<string, string> = { "cache-control": "no-store", vary: "Origin" };
  if (!origin || !allowedOrigins(env() as unknown as Record<string, string | undefined>).has(origin)) return base;
  return {
    ...base,
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
  };
}

const answer = (body: unknown, status: number, headers: Record<string, string>) => NextResponse.json(body, { status, headers });
const refuse = (error: string, message: string, status: number, headers: Record<string, string>, extra: object = {}) =>
  answer({ error, message, ...extra }, status, headers);

export async function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request.headers.get("origin")) });
}

/**
 * The person's "Command palette" key id, made on first use and remembered in this process: it is an id,
 * not a power (every request still resolves it live through `suiteCallerByKeyId`), so remembering it only
 * saves the key listing on each keystroke. Bounded; a revoked key is forgotten and replaced.
 */
const paletteKeys = new Map<string, string>();
async function paletteKeyId(identityId: string, fresh = false): Promise<string> {
  const known = fresh ? undefined : paletteKeys.get(identityId);
  if (known) return known;
  const live = (await listMcpKeys(db, identityId)).find(
    (k) => k.resource === "suite" && k.label === PALETTE_KEY_LABEL && !k.revokedAt && (!k.expiresAt || k.expiresAt > new Date()),
  );
  const id = live ? live.id : (await createSuiteKey(db, { identityId, label: PALETTE_KEY_LABEL, actorIdentityId: identityId })).row.id;
  if (paletteKeys.size >= 5_000) paletteKeys.delete(paletteKeys.keys().next().value!);
  paletteKeys.set(identityId, id);
  return id;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const headers = corsHeaders(origin);
  // A browser sends Origin on every cross-origin POST; one from elsewhere is refused before anything is read.
  if (origin && !headers["access-control-allow-origin"]) return refuse("forbidden_origin", "This origin may not call the palette.", 403, headers);
  if (env().MCP_DISABLED) return refuse("unavailable", "The Codefox connection is switched off.", 503, headers);

  const identity = await getCurrentIdentity();
  const adminOrigin = env().APP_ORIGIN.replace(/\/+$/, "");
  if (!identity) {
    return refuse("signed_out", "Sign in to Codefox to search every app.", 401, headers, {
      signIn: `${adminOrigin}/signin?next=/connections`,
    });
  }

  const raw = await request.text();
  if (raw.length > BODY_MAX) return refuse("too_large", "The request is too large.", 413, headers);
  let body: Record<string, unknown> | null;
  try {
    body = obj(JSON.parse(raw));
  } catch {
    body = null;
  }
  const op = body?.op as Op | undefined;
  if (!body || !op || !(op in limits)) return refuse("bad_request", "op must be query, warm, run or ask.", 400, headers);
  if (limits[op].limited(identity.identityId, Date.now())) return refuse("rate_limited", "Too many requests; wait a moment.", 429, headers);

  // The key row says the identity and its organisation are active; a revoked key is replaced once.
  let resolved = paletteKeys.has(identity.identityId)
    ? await suiteCallerByKeyId(db, await paletteKeyId(identity.identityId), identity.identityId)
    : null;
  if (!resolved?.ok) {
    if (!(await maySuiteConnect(db, identity.identityId))) {
      return refuse("no_app_access", "Your account holds no app this palette can reach.", 403, headers);
    }
    resolved = await suiteCallerByKeyId(db, await paletteKeyId(identity.identityId, true), identity.identityId);
  }
  if (!resolved.ok) return refuse("no_app_access", `Codefox will not act for you right now (${resolved.code}).`, 403, headers);

  const e = env() as unknown as Record<string, string | undefined>;
  const deps = suiteGatewayDeps(resolved.caller, { cache: toolCache });
  const ctx: PaletteContext = {
    // Never the organisation's run-without-asking: a palette write is confirmed by the person's click.
    deps: { ...deps, runWithoutAsking: async () => false },
    // The click is the confirmation, so the product's own confirm gate is answered for that one call.
    confirmedDeps: () => ({ ...deps, runWithoutAsking: async () => true }),
    origin: (app) => originFor(app, e),
    // Ask Codefox, only where the operator named an agent (PALETTE_ASK_URL); unset, no Ask row.
    ask: askAgentFrom(env().PALETTE_ASK_URL),
    // The agent's turn, through this service's own gateway as app `management`: metered, limited and routed like any product's.
    turn: async (system, messages, tools) => {
      const out = await completeForApp("management", {
        v: AI_GATEWAY_TOOLS_CONTRACT_VERSION,
        system,
        user: "",
        messages,
        tools,
        maxTokens: 1_500,
        tier: "best",
        requestId: randomUUID(),
        // Whose turn it is, so it shows in their own AI usage on /profile.
        externalUserId: identity.identityId,
      });
      if (!out.ok) return { ok: false, code: out.code };
      const content = out.response.content ?? (out.response.text ? [{ type: "text" as const, text: out.response.text }] : []);
      return { ok: true, content, stopReason: out.response.stopReason ?? "end_turn" };
    },
  };

  if (op === "warm") return answer(await paletteWarm(ctx), 200, headers);
  if (op === "query") {
    const q = str(body.q, 200);
    // Newline-delimited JSON, one event a line, flushed as each is ready (nginx told not to buffer it).
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: QueryEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        if (q.length < 2) emit({ type: "done", failed: [] });
        else await paletteQuery(q, ctx, emit).catch(() => emit({ type: "done", failed: [] }));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { ...headers, "content-type": "application/x-ndjson; charset=utf-8", "x-accel-buffering": "no" },
    });
  }
  if (op === "run") {
    const tool = str(body.tool, 64);
    const args = body.arguments === undefined ? {} : obj(body.arguments);
    if (!tool || !args) return refuse("bad_request", "run needs tool and an arguments object.", 400, headers);
    const ran = await paletteRun(tool, args, body.confirmed === true, ctx);
    return "status" in ran ? refuse(ran.error, ran.message, ran.status, headers) : answer(ran, 200, headers);
  }
  const turns = boundedTurns(body.messages);
  if (!turns) return refuse("bad_request", "ask needs messages ending with the person's.", 400, headers);
  const c = obj(body.confirm);
  const confirm = c && str(c.tool, 64) && obj(c.arguments ?? {}) ? { tool: str(c.tool, 64), arguments: obj(c.arguments ?? {})! } : null;
  const asked = await paletteAsk(turns, confirm, ctx);
  return "status" in asked ? refuse(asked.error, asked.message, asked.status, headers) : answer(asked, 200, headers);
}
