import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { SIGNATURE_HEADER, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { TRANSCRIBE_META_HEADER, transcribeSignedBody } from "@codefox/shared/ai/core.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";

/**
 * The authentication gate every `/api/llm/*` route shares — one copy, so the
 * chat and classify routes cannot drift apart on the part that keeps the
 * estate's vendor keys behind a signature.
 *
 * Modeled on `/api/apps/link`: signed over the **raw** body via the calling
 * app's own feed secret (`feedSecretFor`), bound to app + path with
 * `signedGatewayPayload` so a signature captured on one route cannot be
 * replayed against another that shares the secret, and bounded to a replay
 * window by the timestamp.
 */

/** Matches `adminGatewayBackend`'s literal header name — not yet a shared
 *  export the way `SIGNATURE_HEADER`/`TIMESTAMP_HEADER` are. */
export const APP_HEADER = "x-codefox-app";

/** Enforced BEFORE `JSON.parse` — a client should not get to spend this
 *  service's CPU parsing a body this large in the first place. */
export const MAX_BODY_BYTES = 1_000_000;

/** `/transcribe`'s metadata header: a few short fields, never near this. */
const MAX_TRANSCRIBE_META_BYTES = 4_096;

/** A coded error looks like `anthropic_502` or `anthropic_400:overloaded_error`
 *  — short, `[\w.:-]` only. Anything else (an AbortSignal timeout's "The
 *  operation was aborted", undici's "fetch failed"/"terminated", or any other
 *  throw a route did not anticipate) is refused down to a generic code
 *  rather than forwarded — the sink that keeps `llm_usage.error_code` and the
 *  502 body free of arbitrary thrown text, independent of every call site
 *  upstream getting its own throat-clearing right. */
const ERROR_CODE_SHAPE = /^[\w.:-]{1,64}$/;

export function safeSinkErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return ERROR_CODE_SHAPE.test(message) ? message : "upstream_error";
}

export type Refuse = (error: string, status: number, headers?: Record<string, string>) => NextResponse;

type Refused = { ok: false; response: NextResponse };

export type GatewayAuthResult = Refused | { ok: true; app: AppId; json: unknown; refuse: Refuse };

export interface GatewayAuthOptions {
  /** The path the client signs — must agree with its `path` option, since
   *  the route's own URL is not otherwise bound into the signature. */
  path: string;
  /** Headers that only make sense on a request going straight to a vendor —
   *  carrying one means a caller that thinks this is a passthrough proxy, or
   *  an attempt to smuggle a second credential through a channel that is
   *  supposed to carry exactly one. */
  forbiddenHeaders: readonly string[];
}

/** The refusal every gate step answers with, bound to the app the request claims. */
function refusals(request: Request) {
  // Parsed up front so `refuse` can name the app on every refusal, including
  // the ones before the app check itself.
  const appParsed = appIdSchema.safeParse(request.headers.get(APP_HEADER));

  // One line per refusal, because before the meter row a 401 / 403 / 429 / 503
  // leaves no trace but a non-200 in the host's nginx log. Content-free like
  // `llm_usage`: the app id only when it parsed as one (the claim, not proof —
  // a `bad_signature` line is exactly the caller who failed to prove it), the
  // code and the status; never the body, headers, timestamp or signature.
  const refuse: Refuse = (error, status, headers) => {
    console.warn(`[llm-gateway] refused app=${appParsed.success ? appParsed.data : "unknown"} code=${error} status=${status}`);
    return NextResponse.json({ error }, { status, ...(headers ? { headers } : {}) });
  };
  const refused = (error: string, status: number): Refused => ({ ok: false, response: refuse(error, status) });
  return { appParsed, refuse, refused };
}

/** Everything that needs no body: no vendor header, a known app holding a feed secret, a timestamp inside the window. */
function checkCaller(
  request: Request,
  appParsed: ReturnType<typeof appIdSchema.safeParse>,
  forbiddenHeaders: readonly string[],
  refused: (error: string, status: number) => Refused,
): Refused | { ok: true; app: AppId; timestamp: string } {
  for (const header of forbiddenHeaders) {
    if (request.headers.get(header) !== null) {
      return refused("provider_header_forbidden", 400);
    }
  }

  if (!appParsed.success) {
    return refused("unknown_app", 400);
  }
  const app = appParsed.data;

  if (!feedSecretFor(app)) {
    // Covers an app with no feed secret configured on this box (always
    // `management`: the console reads its own database directly) — and
    // refuses rather than falling through to another app's key.
    return refused("no_feed_secret", 403);
  }

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return refused("bad_timestamp", 401);
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return refused("stale_request", 401);
  }
  return { ok: true, app, timestamp };
}

/**
 * Everything up to and including `JSON.parse`, in the order `/complete` has
 * always run it. Returns the refusal to send, or the authenticated app, the
 * parsed body and a `refuse` bound to that app for the route's own checks.
 */
export async function authenticateGatewayRequest(
  request: Request,
  { path, forbiddenHeaders }: GatewayAuthOptions,
): Promise<GatewayAuthResult> {
  const { appParsed, refuse, refused } = refusals(request);

  // Checked BEFORE `request.text()` buffers anything — an unauthenticated
  // caller with a declared multi-gigabyte body gets refused before this
  // process allocates for it, not after. Kept alongside the post-read byte
  // check below (defense in depth): a missing or lying Content-Length still
  // gets caught after the fact, just not before allocation in that edge case.
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return refused("payload_too_large", 413);
  }

  const raw = await request.text();

  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return refused("payload_too_large", 413);
  }

  const caller = checkCaller(request, appParsed, forbiddenHeaders, refused);
  if (!caller.ok) return caller;
  const { app, timestamp } = caller;

  // Signed over the **raw** body, not the re-serialized parse — see
  // `/api/apps/link` for the same rule and why.
  if (!verifyFeedSignature(app, signedGatewayPayload(timestamp, app, path, raw), request.headers.get(SIGNATURE_HEADER))) {
    return refused("bad_signature", 401);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return refused("bad_body", 400);
  }

  return { ok: true, app, json, refuse };
}

/** The body, read a chunk at a time and abandoned the moment it passes `max` — never buffered past the cap. */
async function readCapped(request: Request, max: number): Promise<Buffer | null> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

export type TranscribeAuthResult = Refused | { ok: true; app: AppId; meta: unknown; audio: Buffer; refuse: Refuse };

/**
 * `/transcribe`'s gate: the same caller checks, signature and refusal log as
 * the JSON routes, for a body that is audio rather than JSON. Its cap is its
 * own (`maxBytes`), and the JSON routes keep `MAX_BODY_BYTES`.
 *
 * The metadata rides in `x-codefox-transcribe`; the signature covers it
 * verbatim and the audio's SHA-256 (`transcribeSignedBody`), so a captured
 * signature cannot carry a different piece of audio or a different model.
 * The body-free checks run BEFORE the audio is read: an unknown app or a stale
 * timestamp costs this process no upload.
 */
export async function authenticateTranscribeRequest(
  request: Request,
  { path, forbiddenHeaders, maxBytes }: GatewayAuthOptions & { maxBytes: number },
): Promise<TranscribeAuthResult> {
  const { appParsed, refuse, refused } = refusals(request);

  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return refused("payload_too_large", 413);
  }

  const caller = checkCaller(request, appParsed, forbiddenHeaders, refused);
  if (!caller.ok) return caller;
  const { app, timestamp } = caller;

  const metaRaw = request.headers.get(TRANSCRIBE_META_HEADER);
  if (!metaRaw || Buffer.byteLength(metaRaw, "utf8") > MAX_TRANSCRIBE_META_BYTES) {
    return refused("bad_body", 400);
  }

  const audio = await readCapped(request, maxBytes);
  if (!audio) {
    return refused("payload_too_large", 413);
  }

  const digest = createHash("sha256").update(audio).digest("hex");
  if (
    !verifyFeedSignature(
      app,
      signedGatewayPayload(timestamp, app, path, transcribeSignedBody(metaRaw, digest)),
      request.headers.get(SIGNATURE_HEADER),
    )
  ) {
    return refused("bad_signature", 401);
  }

  if (audio.byteLength === 0) {
    return refused("bad_body", 400);
  }
  let meta: unknown;
  try {
    meta = JSON.parse(metaRaw);
  } catch {
    return refused("bad_body", 400);
  }

  return { ok: true, app, meta, audio, refuse };
}
