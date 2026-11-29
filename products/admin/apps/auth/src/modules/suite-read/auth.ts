import { appIdSchema } from "@codefox/shared/contracts/events.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { SIGNATURE_HEADER, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import {
  SUITE_APP_HEADER,
  SUITE_READ_REQUESTERS,
  SUITE_READ_TOKEN_PATH,
  parseSuiteMintRequest,
  type SuiteMintError,
  type SuiteMintRequest,
  type SuiteReadRequester,
} from "@codefox/shared/contracts/suite-graph.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";

/**
 * The gate on `POST /api/suite/read-token` (Library phase 4, design §7.6): who
 * may ask for a reader-bound token at all.
 *
 * The AI gateway's gate (`app/api/llm/gateway-auth.ts`), built from the same
 * pieces: the caller's own feed secret (`feedSecretFor`), a signature over the
 * raw body bound to app and path (`signedGatewayPayload`), and the same replay
 * window on the timestamp. A signature made for `/api/llm/complete`, or by
 * another app, never verifies here. It answers in the contract's own codes
 * (`SUITE_MINT_ERRORS`) rather than the gateway's, and only an app on
 * `SUITE_READ_REQUESTERS` may ask, which today is Library alone.
 *
 * Nothing here is keyed on a nonce: the request carries none, and one person's
 * two identical asks within a second (a page and its graph) are both
 * legitimate. A captured request is good only inside the window, only here,
 * and only for tokens that are themselves single-use and 60 seconds long.
 */

/** A mint call is an id and at most three asks: a few hundred bytes. */
export const MINT_MAX_BODY_BYTES = 8_192;

export type MintCall =
  | { ok: true; requester: SuiteReadRequester; request: SuiteMintRequest }
  | { ok: false; error: SuiteMintError; status: number };

const isRequester = (app: string): app is SuiteReadRequester => (SUITE_READ_REQUESTERS as readonly string[]).includes(app);

export async function authenticateMintCall(request: Request, now: Date = new Date()): Promise<MintCall> {
  const refuse = (error: SuiteMintError, status: number): MintCall => ({ ok: false, error, status });

  // Before the body is read: an unauthenticated caller does not get to make
  // this process buffer a large one.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MINT_MAX_BODY_BYTES) return refuse("invalid_body", 413);

  const app = appIdSchema.safeParse(request.headers.get(SUITE_APP_HEADER));
  if (!app.success) return refuse("unknown_app", 400);
  if (!isRequester(app.data)) return refuse("unknown_requester", 403);
  const requester = app.data;
  // No secret for it on this box: refused rather than falling through to
  // another app's key.
  if (!feedSecretFor(requester)) return refuse("not_configured", 503);

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return refuse("bad_timestamp", 401);
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > DEFAULT_MAX_SKEW_SECONDS) {
    return refuse("stale_request", 401);
  }

  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > MINT_MAX_BODY_BYTES) return refuse("invalid_body", 413);

  // Over the raw body, never a re-serialized parse.
  const payload = signedGatewayPayload(timestamp, requester, SUITE_READ_TOKEN_PATH, raw);
  if (!verifyFeedSignature(requester, payload, request.headers.get(SIGNATURE_HEADER))) {
    return refuse("bad_signature", 401);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const parsed = parseSuiteMintRequest(json);
  if (!parsed.ok) return refuse("invalid_body", 400);
  return { ok: true, requester, request: parsed.request };
}
