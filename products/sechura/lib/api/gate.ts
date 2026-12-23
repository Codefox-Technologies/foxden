import { creatorRefusalDetail } from "@codefox/shared/keys/creator-gate.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { readJson } from "@codefox/shared/http/body.ts";
import { API_KEY_LIMIT, rateLimitHeaders, rateLimitInfo, rateLimitRefund, type RateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { readMcpCredential } from "@codefox/shared/mcp/credential.ts";
import { looksLikeSuiteToken } from "@codefox/shared/mcp/suite-token.ts";
import type { Actor } from "@/lib/access/actor";
import { actorFromApiKey, KEY_SHAPE, touchApiKey } from "@/lib/auth/api-keys";
import { suiteAuth } from "@/lib/mcp/suite-token";
import { requestMeta } from "@/lib/auth/cookies";
import { isStorableDeep } from "@/lib/core/storable";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { MaintenanceError } from "@/lib/ops/fence";
import { problemOf } from "./errors";

/**
 * The machine-channel gate shared by /api/v1 and /api/suite/tools. Limits run BEFORE the database lookup:
 * - per client IP, for keys that turn out not to be valid (a token is given back once the key proves
 * valid);
 * - 120 calls/min per credential, keyed on the key's digest;
 * - after it, 300 calls/min per principal across all its credentials, so more keys buy no more throughput.
 * A revoked key or a deactivated holder stops on the very next call.
 * The limits are PER PROCESS: run the API as a single process. The client IP is the right-most hop of
 * X-Forwarded-For, which the edge must overwrite with the peer address (`proxy_set_header X-Forwarded-For
 * $remote_addr`).
 */
export const PRINCIPAL_LIMIT = { max: 300, windowMs: 60_000 };
export const BAD_KEY_IP_LIMIT = { max: 30, windowMs: 60_000 };
export const MAX_BODY_BYTES = 1_000_000;

export interface Gate { actor: Actor; headers: Record<string, string> }

const UNAUTHORIZED = { "WWW-Authenticate": 'Bearer realm="sechura"' };
const unauthorized = () =>
  problemOf({ status: 401, code: "unauthorized", message: "That API key isn't valid, was revoked, or its holder is deactivated." }, UNAUTHORIZED);

const tooMany = (b: RateLimitInfo) =>
  problemOf({ status: 429, code: "rate_limited", message: "Too many calls. Slow down and retry shortly." },
    { ...rateLimitHeaders(b), "Retry-After": String(Math.max(1, Math.ceil(b.resetSeconds / b.limit))) });

// Only a confirmed failure spends the allowance. When pending checks hold the last tokens, wait for their
// verdict before sending a 429. The queue is bounded.
const pending = new Map<string, { active: number; waiting: Array<() => void> }>();

async function checkCredential(ip: string, check: () => Promise<Gate | Response>): Promise<Gate | Response> {
  const group = pending.get(ip) ?? { active: 0, waiting: [] };
  let limit = rateLimitInfo("api_bad_key_ip", ip, BAD_KEY_IP_LIMIT);
  while (!limit.ok) {
    if (!group.active || group.waiting.length >= PRINCIPAL_LIMIT.max) return tooMany(limit);
    await new Promise<void>((resume) => group.waiting.push(resume));
    limit = rateLimitInfo("api_bad_key_ip", ip, BAD_KEY_IP_LIMIT);
  }
  pending.set(ip, group);
  group.active++;
  let failed = false;
  try {
    const result = await check();
    failed = result instanceof Response && result.status === 401;
    return result;
  } finally {
    if (!failed) rateLimitRefund("api_bad_key_ip", ip);
    group.active--;
    if (!group.active) {
      pending.delete(ip);
      for (const resume of group.waiting.splice(0)) resume();
    } else if (!failed) group.waiting.shift()?.();
  }
}

export async function authenticate(req: Request): Promise<Gate | Response> {
  const token = readMcpCredential((name) => req.headers.get(name));
  if (!token) return problemOf({ status: 401, code: "unauthorized", message: "Send an API key as `Authorization: Bearer swk_…`." }, UNAUTHORIZED);

  return checkCredential(requestMeta(req).ip ?? "unknown", () => checkKey(token));
}

async function checkKey(token: string): Promise<Gate | Response> {
  if (!KEY_SHAPE.test(token)) return unauthorized();

  const perKey = rateLimitInfo("api", sha256Hex(token), API_KEY_LIMIT);
  if (!perKey.ok) return tooMany(perKey);

  const r = await withReadSnapshot((tx) => actorFromApiKey(tx, token));
  if (!r.ok) {
    if (!r.creatorRefusal) return unauthorized();
    return problemOf({ status: 401, code: r.creatorRefusal, message: creatorRefusalDetail(r.creatorRefusal, "Sechura") }, UNAUTHORIZED);
  }

  const perPrincipal = rateLimitInfo("api_principal", r.actor.principal.id, PRINCIPAL_LIMIT);
  if (!perPrincipal.ok) return tooMany(perPrincipal);
  const binding = perPrincipal.remaining < perKey.remaining ? perPrincipal : perKey;

  // Under the maintenance fence a read keeps working without its stamp.
  await withCommandTx((tx) => touchApiKey(tx, r.key.id)).catch((e: unknown) => {
    if (!(e instanceof MaintenanceError)) throw e;
  });
  return { actor: r.actor, headers: rateLimitHeaders(binding) };
}

const suiteRefused = () =>
  problemOf({ status: 401, code: "unauthorized", message: "This Codefox gateway token was not accepted." }, UNAUTHORIZED);

/**
 * The tool endpoint accepts only a single-use token signed by Admin.
 * - Without `CODEFOX_AUTH_ISSUER` there is no key to trust, and a JWS is refused unread.
 * - Resolved strictly by `app_user_id`, never by the address, which would land an unlinked identity on
 * whichever account carries it. Null or unknown refuses.
 * - The person's own authority, nothing more: active and admitted by the access feed. `suite` is a machine
 * channel, so it approves no configuration and manages nobody.
 * - The same rate limits as a key.
 */
export async function authenticateMcp(req: Request): Promise<Gate | Response> {
  const token = readMcpCredential((name) => req.headers.get(name));
  return checkCredential(requestMeta(req).ip ?? "unknown", async () =>
    token && looksLikeSuiteToken(token) ? checkSuiteToken(token) : suiteRefused());
}

async function checkSuiteToken(token: string): Promise<Gate | Response> {
  const actor = await suiteAuth.resolve(token);
  if (!actor) return suiteRefused();

  const perPrincipal = rateLimitInfo("api_principal", actor.principal.id, PRINCIPAL_LIMIT);
  if (!perPrincipal.ok) return tooMany(perPrincipal);
  return { actor, headers: rateLimitHeaders(perPrincipal) };
}

/** Under the 1 MB cap: content-length first, then a byte-counting stream. */
export async function readBody(req: Request, headers: Record<string, string> = {}): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  const r = await readJson(req, MAX_BODY_BYTES);
  // No column or jsonb value can hold a NUL or a lone surrogate, so they are refused at the edge.
  if (r.ok && !isStorableDeep(r.value))
    return { ok: false, res: problemOf({ status: 422, code: "validation", message: "The body holds a character that can't be stored (a NUL or a lone surrogate)." }, headers) };
  if (r.ok) return { ok: true, value: r.value };
  const w = r.error === "payload_too_large" ? { status: 413, code: "payload_too_large", message: "Request bodies are limited to 1 MB." }
    : r.error === "bad_content_type" ? { status: 415, code: "unsupported_media_type", message: "Send the body as application/json." }
    : { status: 400, code: "invalid_json", message: "The body isn't valid JSON." };
  return { ok: false, res: problemOf(w, headers) };
}
