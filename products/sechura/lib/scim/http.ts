import { sql } from "drizzle-orm";
import { isStorableDeep } from "@/lib/core/storable";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import { rateLimitInfo, rateLimitRefund } from "@codefox/shared/http/rate-limit.ts";
import type { Actor } from "@/lib/access/actor";
import { requestMeta } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { isDomainError } from "@/lib/core/errors";
import { rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { MaintenanceError } from "@/lib/ops/fence";
import { logError } from "@/lib/ops/log";
import { recordScimEvent } from "./audit";
import { scimDark, SCIM_DARK_DETAIL } from "./dark";
import { isScimError, ScimError, scimNotFound } from "./errors";
import { URN } from "./resources";
import type { ScimCall, ScimReply } from "./service";
import { authenticateScimToken, scimActor, touchScimToken } from "./tokens";

/**
 * The /scim/v2 handler: 404 under Codefox before a token is read; Authorization: Bearer only, with limits
 * before the database (a bad-token budget per address, then 1500 calls a minute per token, per process);
 * the body, 1 MB; then the operation and its audit row in ONE transaction, so nothing SCIM does goes
 * unrecorded. A refusal rolls back and is audited in a transaction of its own.
 * Under the maintenance fence every call answers 503: nothing it did, or read, could be audited.
 */
export const SCIM_TOKEN_LIMIT = { max: 1500, windowMs: 60_000 };
export const BAD_TOKEN_IP_LIMIT = { max: 30, windowMs: 60_000 };
export const MAX_SCIM_BODY = 1_000_000;

const CONTENT_TYPE = "application/scim+json; charset=utf-8";

export function scimJson(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": CONTENT_TYPE, "Cache-Control": "no-store", ...headers } });
}

export function scimErrorResponse(status: number, detail: string, scimType?: string, headers: Record<string, string> = {}): Response {
  return scimJson({ schemas: [URN.error], status: String(status), ...(scimType ? { scimType } : {}), detail }, status, headers);
}

export const scimBase = () => `${env().BASE_URL}/scim/v2`;

interface Gate { actor: Actor; tokenId: string; ip: string | null; headers: Record<string, string> }

const unauthorized = () => scimErrorResponse(401, "Send a SCIM token as Authorization: Bearer swscim_… . It may be wrong or revoked.", undefined, { "WWW-Authenticate": 'Bearer realm="sechura-scim"' });
const tooMany = (resetSeconds: number) => scimErrorResponse(429, "Too many SCIM calls. Retry shortly.", undefined, { "Retry-After": String(Math.max(1, resetSeconds)) });

async function gate(req: Request): Promise<Gate | Response> {
  if (scimDark()) return scimErrorResponse(404, SCIM_DARK_DETAIL);
  const auth = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(auth.trim())?.[1] ?? "";
  if (!token) return unauthorized();
  const ip = requestMeta(req).ip ?? null;
  const byIp = rateLimitInfo("scim_bad_token_ip", ip ?? "unknown", BAD_TOKEN_IP_LIMIT);
  if (!byIp.ok) return tooMany(byIp.resetSeconds);
  const perToken = rateLimitInfo("scim_token", sha256Hex(token), SCIM_TOKEN_LIMIT);
  if (!perToken.ok) {
    rateLimitRefund("scim_bad_token_ip", ip ?? "unknown");
    return tooMany(Math.ceil(perToken.resetSeconds / perToken.limit));
  }
  const r = await withReadSnapshot((tx) => authenticateScimToken(tx, token));
  if (!r.ok) {
    if (r.reason === "revoked") {
      // Unknown tokens are only counted.
      await withCommandTx((tx) => recordScimEvent(tx, {
        workspaceId: r.workspaceId, channel: "scim", tokenId: r.tokenId, action: "token.refused", outcome: "refused", reason: "revoked", ip,
      })).catch((e: unknown) => { if (!(e instanceof MaintenanceError)) throw e; });
    }
    return unauthorized();
  }
  rateLimitRefund("scim_bad_token_ip", ip ?? "unknown");
  const actor = await withReadSnapshot((tx) => scimActor(tx, r.token));
  await withCommandTx((tx) => touchScimToken(tx, r.token.id)).catch((e: unknown) => { if (!(e instanceof MaintenanceError)) throw e; });
  return { actor, tokenId: r.token.id, ip, headers: {} };
}

/** The shared reader knows only application/json. */
async function readBody(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; error: ScimError }> {
  const media = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (media !== "application/scim+json" && media !== "application/json")
    return { ok: false, error: new ScimError(415, undefined, "Send the body as application/scim+json.", "media_type") };
  const headers = new Headers(req.headers);
  headers.set("content-type", "application/json");
  const r = await readJson(new Request(req.url, { method: req.method, headers, body: req.body, duplex: "half" } as RequestInit), MAX_SCIM_BODY);
  // Anywhere in the body: a 400, not a failed statement.
  if (r.ok) return isStorableDeep(r.value) ? { ok: true, value: r.value } : { ok: false, error: new ScimError(400, "invalidValue", "A value holds a character that can't be stored.", "invalid_value") };
  return {
    ok: false,
    error: r.error === "payload_too_large"
      ? new ScimError(413, undefined, "A SCIM request body is limited to 1 MB.", "too_large")
      : new ScimError(400, "invalidSyntax", "The body isn't valid JSON.", "invalid_syntax"),
  };
}

/**
 * The gate authenticates in a transaction of its own, so a revoke could land while a call waits. The
 * operation's own transaction checks the token again: a read as its first statement, a write just before
 * it commits, with the token's row locked FOR SHARE.
 */
class TokenRevoked extends Error {}
async function assertTokenLive(tx: Tx, tokenId: string, write: boolean): Promise<void> {
  const live = await rows(tx, sql`SELECT 1 FROM scim_token WHERE id = ${tokenId} AND revoked_at IS NULL ${write ? sql`FOR SHARE` : sql``}`);
  if (!live.length) throw new TokenRevoked();
}

type Op = (tx: Tx, call: ScimCall) => Promise<ScimReply>;
type RouteCtx = { params: Promise<Record<string, string>> };

/**
 * `action` names the audit row of a call refused before the operation chose one; `targetType` what an
 * `[id]` route's id names.
 */
export function scimRoute(op: Op, opts: { action: string; body?: boolean; read?: boolean; targetType?: "user" | "group" }) {
  return async (req: Request, ctx?: RouteCtx): Promise<Response> => {
    const g = await gate(req);
    if (g instanceof Response) return g;
    const id = (await ctx?.params)?.id;
    const workspaceId = g.actor.principal.workspaceId;
    const refuse = async (e: ScimError): Promise<Response> => {
      await withCommandTx((tx) => recordScimEvent(tx, {
        workspaceId, channel: "scim", tokenId: g.tokenId, ip: g.ip, action: opts.action, outcome: "refused", reason: e.reason,
        ...(opts.targetType && isUuid(id) ? { targetType: opts.targetType, targetId: id } : {}),
      })).catch((err: unknown) => { if (!(err instanceof MaintenanceError)) throw err; });
      return scimErrorResponse(e.status, e.detail, e.scimType);
    };

    let body: unknown;
    if (opts.body) {
      const b = await readBody(req);
      if (!b.ok) return refuse(b.error);
      body = b.value;
    }
    try {
      const call: ScimCall = { actor: g.actor, base: scimBase(), url: new URL(req.url), req, ...(id !== undefined ? { id } : {}), ...(opts.body ? { body } : {}) };
      const reply = await withCommandTx(async (tx) => {
        if (opts.read) {
          await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
          await assertTokenLive(tx, g.tokenId, false);
        }
        const r = await op(tx, call);
        if (!opts.read) await assertTokenLive(tx, g.tokenId, true);
        await recordScimEvent(tx, { workspaceId, channel: "scim", tokenId: g.tokenId, ip: g.ip, ...r.audit });
        return r;
      });
      if (reply.status === 204 || reply.status === 304) return new Response(null, { status: reply.status, headers: { "Cache-Control": "no-store", ...reply.headers } });
      return scimJson(reply.body, reply.status, reply.headers);
    } catch (e) {
      if (e instanceof TokenRevoked) {
        await withCommandTx((tx) => recordScimEvent(tx, {
          workspaceId, channel: "scim", tokenId: g.tokenId, ip: g.ip, action: "token.refused", outcome: "refused", reason: "revoked",
        })).catch((err: unknown) => { if (!(err instanceof MaintenanceError)) throw err; });
        return unauthorized();
      }
      if (isScimError(e)) return refuse(e);
      if (isDomainError(e) && e.code === "not_found") return refuse(scimNotFound());
      if (e instanceof MaintenanceError) return scimErrorResponse(503, e.message, undefined, { "Retry-After": "30" });
      logError("scim: unexpected error", e);
      return scimErrorResponse(500, "Something went wrong on our side. Try again.");
    }
  };
}

/** Behind the same dark switch and token; not audited (it reads no one). */
export function scimStatic(doc: (base: string, id?: string) => unknown | null) {
  return async (req: Request, ctx?: RouteCtx): Promise<Response> => {
    const g = await gate(req);
    if (g instanceof Response) return g;
    const body = doc(scimBase(), (await ctx?.params)?.id);
    return body === null ? scimErrorResponse(404, "No such resource.") : scimJson(body);
  };
}
