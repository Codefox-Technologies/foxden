import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AI_GATEWAY_TOOLS_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { configuredProviders, env } from "@/config/env";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { rateLimiter } from "@/modules/device/rate-limit";
import { completeForApp } from "@/modules/llm/complete";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { resolveAppLimits } from "@/modules/llm/limits";
import { resolveRouting } from "@/modules/llm/policy";
import { providerForModel } from "@/modules/llm/pricing";
import { createSuiteKey, listMcpKeys, maySuiteConnect, suiteCallerByKeyId } from "@/modules/mcp-keys/service";
import { ToolCache } from "@/suite-mcp/gateway";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import {
  allowedOrigins,
  paletteQuery,
  paletteWarm,
  type QueryEvent,
} from "@/suite-mcp/palette";
import { askZone, boundedTurns, paletteAsk, sharedPage, type AskContext, type AskEvent } from "@/suite-mcp/palette-ask";
import { paletteConfirm, paletteRun, PendingChanges, type ChangeContext } from "@/suite-mcp/palette-change";

/**
 * The suite's ⌘K. The browser calls it directly with the person's Admin session cookie (`SameSite=Lax`, so
 * sibling subdomains send it), never through the product's server. CORS answers only the suite's own origins.
 * It acts under a `cfs_` key of the person's own, "Command palette", so its calls are audited, parked and
 * directed like any connection's. The key's token is never kept: the row is an identity for the audit, not a
 * credential anybody holds.
 */
export const dynamic = "force-dynamic";

const PALETTE_KEY_LABEL = "Command palette";
const BODY_MAX = 64 * 1024;
const toolCache = new ToolCache();
/** Each waits for the click that runs it once. */
const pending = new PendingChanges();
const limits = {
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
 * An id, not a power: every request still resolves it live through `suiteCallerByKeyId`. Remembered only to
 * save the key listing on each keystroke; a revoked key is forgotten and replaced.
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

/**
 * Whether Admin's own AI is on and its model's vendor has a key. A reached limit is not that: it passes, and
 * the answer says so.
 */
async function assistantReady(): Promise<boolean> {
  const [limits, route, stored] = await Promise.all([resolveAppLimits(db, "management"), resolveRouting(db, "management", "best"), loadStoredProviderKeys(db)]);
  const vendor = providerForModel(route.model);
  return limits.enabled && vendor !== null && configuredProviders(stored).includes(vendor);
}

/** So no proxy closes a quiet stream during a long model turn. */
const HEARTBEAT_MS = 15_000;

/**
 * Newline-delimited JSON, flushed as each event is ready (nginx is told not to buffer it). An empty line is a
 * heartbeat, which the reader skips.
 */
function streamed<E>(request: Request, headers: Record<string, string>, work: (emit: (event: E) => void, signal: AbortSignal) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const gone = new AbortController();
  request.signal.addEventListener("abort", () => gone.abort(), { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (line: string) => {
        if (gone.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(line));
        } catch {
          gone.abort();
        }
      };
      const beat = setInterval(() => write("\n"), HEARTBEAT_MS);
      try {
        await work((event) => write(`${JSON.stringify(event)}\n`), gone.signal);
      } finally {
        clearInterval(beat);
        if (!gone.signal.aborted) controller.close();
      }
    },
    cancel() {
      gone.abort();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { ...headers, "content-type": "application/x-ndjson; charset=utf-8", "x-accel-buffering": "no" },
  });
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
  const ctx: ChangeContext = {
    pending,
    person: { id: identity.identityId, name: identity.name, email: identity.email },
    zone: askZone(body.zone),
    fromAdmin: origin === adminOrigin,
    // Never the organisation's run-without-asking: a palette write is confirmed by the person's click.
    deps: { ...deps, runWithoutAsking: async () => false },
    // The click is the confirmation, so the product's own confirm gate is answered for that one call.
    confirmedDeps: () => ({ ...deps, runWithoutAsking: async () => true }),
    origin: (app) => originFor(app, e),
  };

  if (op === "warm") {
    const [warmed, ready] = await Promise.all([paletteWarm(ctx), assistantReady().catch(() => false)]);
    // `who` only tells one person from the next in a shared browser, so a conversation kept there is shown to
    // nobody else.
    return answer({ ...warmed, ask: ready, who: createHash("sha256").update(`palette:${identity.identityId}`).digest("hex").slice(0, 16) }, 200, headers);
  }
  if (op === "query") {
    const q = str(body.q, 200);
    return streamed<QueryEvent>(request, headers, async (emit) => {
      if (q.length < 2) emit({ type: "done", failed: [] });
      else await paletteQuery(q, ctx, emit).catch(() => emit({ type: "done", failed: [] }));
    });
  }
  // With a click's id, nothing else in the body is read.
  const c = obj(body.confirm);
  const confirm = c && str(c.id, 64) ? { id: str(c.id, 64), look: c.look === true } : null;
  if (op === "run") {
    if (confirm) return answer(await paletteConfirm(confirm.id, ctx), 200, headers);
    const tool = str(body.tool, 64);
    const args = body.arguments === undefined ? {} : obj(body.arguments);
    if (!tool || !args) return refuse("bad_request", "run needs tool and an arguments object.", 400, headers);
    const ran = await paletteRun(tool, args, ctx);
    return "status" in ran ? refuse(ran.error, ran.message, ran.status, headers) : answer(ran, 200, headers);
  }
  const turns = boundedTurns(body.messages, confirm !== null) ?? (confirm ? [] : null);
  if (!turns) return refuse("bad_request", "ask needs messages ending with the person's.", 400, headers);
  const asking: AskContext = {
    ...ctx,
    // Through this service's own gateway as app `management`: metered, limited and routed like any product's.
    turn: async (system, messages, tools) => {
      const out = await completeForApp("management", {
        v: AI_GATEWAY_TOOLS_CONTRACT_VERSION,
        system,
        user: "",
        messages,
        tools,
        maxTokens: 3_000,
        tier: "best",
        cache: true,
        requestId: randomUUID(),
        externalUserId: identity.identityId,
      });
      if (!out.ok) return { ok: false, code: out.code };
      const content = out.response.content ?? (out.response.text ? [{ type: "text" as const, text: out.response.text }] : []);
      return { ok: true, content, stopReason: out.response.stopReason ?? "end_turn" };
    },
  };
  return streamed<AskEvent>(request, headers, (emit, signal) =>
    paletteAsk({ turns, confirm, page: sharedPage(body.page) }, asking, emit, signal).catch(() => {
      emit({ type: "error", error: "failed", message: "The assistant could not answer just now. Try again." });
      emit({ type: "done" });
    }),
  );
}
