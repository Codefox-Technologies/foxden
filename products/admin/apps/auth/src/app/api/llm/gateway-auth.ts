import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { SIGNATURE_HEADER, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { TRANSCRIBE_META_HEADER, transcribeSignedBody } from "@codefox/shared/ai/core.ts";
import { readCapped } from "@codefox/shared/http/body.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";

/**
 * The authentication gate every `/api/llm/*` route shares, so the routes cannot drift. Signed over the **raw**
 * body with the calling app's own feed secret, bound to app and path (`signedGatewayPayload`) so a signature
 * captured on one route fails on another, and bounded by the timestamp.
 */

/** Must equal `adminGatewayBackend`'s literal header name. */
const APP_HEADER = "x-codefox-app";

/** Enforced BEFORE `JSON.parse`, so a client cannot spend this service's CPU on a huge body. */
const MAX_BODY_BYTES = 1_000_000;

const MAX_TRANSCRIBE_META_BYTES = 4_096;

/**
 * A coded error looks like `anthropic_502` or `anthropic_400:overloaded_error`. Any other thrown text becomes
 * a generic code, so `llm_usage.error_code` and the 502 body never carry arbitrary text.
 */
const ERROR_CODE_SHAPE = /^[\w.:-]{1,64}$/;

export function safeSinkErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return ERROR_CODE_SHAPE.test(message) ? message : "upstream_error";
}

type Refuse = (error: string, status: number, headers?: Record<string, string>) => NextResponse;

type Refused = { ok: false; response: NextResponse };

type GatewayAuthResult = Refused | { ok: true; app: AppId; json: unknown; refuse: Refuse };

interface GatewayAuthOptions {
  /** Must equal the client's `path` option: it is bound into the signature. */
  path: string;
  /**
   * Headers for a vendor's own API: a caller that thinks this is a proxy, or a second credential being smuggled
   * in.
   */
  forbiddenHeaders: readonly string[];
  maxBytes?: number;
}

function refusals(request: Request) {
  // Parsed first so `refuse` can name the app on every refusal.
  const appParsed = appIdSchema.safeParse(request.headers.get(APP_HEADER));

  // One log line per refusal, because before the meter row nothing else records it. Only the app id (the claim,
  // not proof), the code and the status; never the body, headers, timestamp or signature.
  const refuse: Refuse = (error, status, headers) => {
    console.warn(`[llm-gateway] refused app=${appParsed.success ? appParsed.data : "unknown"} code=${error} status=${status}`);
    return NextResponse.json({ error }, { status, ...(headers ? { headers } : {}) });
  };
  const refused = (error: string, status: number): Refused => ({ ok: false, response: refuse(error, status) });
  return { appParsed, refuse, refused };
}

/** Everything that needs no body. */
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
    // Always so for `management`, which reads its own database. Refuses instead of falling through to another
    // app's key.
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

export async function authenticateGatewayRequest(
  request: Request,
  { path, forbiddenHeaders, maxBytes = MAX_BODY_BYTES }: GatewayAuthOptions,
): Promise<GatewayAuthResult> {
  const { appParsed, refuse, refused } = refusals(request);

  // BEFORE `request.text()` buffers anything, so an unauthenticated caller cannot make this process allocate a
  // huge body. A missing or lying Content-Length is caught by the byte check after the read.
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return refused("payload_too_large", 413);
  }

  const raw = await request.text();

  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    return refused("payload_too_large", 413);
  }

  const caller = checkCaller(request, appParsed, forbiddenHeaders, refused);
  if (!caller.ok) return caller;
  const { app, timestamp } = caller;

  // Signed over the **raw** body, not the re-serialized parse.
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

type TranscribeAuthResult = Refused | { ok: true; app: AppId; meta: unknown; audio: Buffer; refuse: Refuse };

/**
 * `/transcribe`'s gate: the same checks for a body that is audio. The signature covers the metadata header
 * verbatim and the audio's SHA-256 (`transcribeSignedBody`), so it cannot carry other audio or another model.
 * The body-free checks run BEFORE the audio is read.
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

  // Read a chunk at a time and abandoned the moment it passes the cap.
  const bytes = await readCapped(request, maxBytes);
  if (!bytes) {
    return refused("payload_too_large", 413);
  }
  const audio = Buffer.from(bytes.buffer);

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
