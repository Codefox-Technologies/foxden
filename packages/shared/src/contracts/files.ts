/**
 * Fetching a file that lives in another product, and verifying that request on the owner.
 * A `FileRef` grants nothing; the request is signed with the pair's own event secret (the identity
 * service is never on the per-request path). The owner authorizes; `requestedBy` is audit-only.
 */

import { signBody, signedGatewayPayload, SIGNATURE_HEADER, verifySignature } from "./hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./feed-client.ts";
import type { AppId, FileRef } from "./events.ts";

export const FILE_FETCH_MAX_BYTES = 50 * 1024 * 1024;

export const FILE_FETCH_TIMEOUT_MS = 15_000;

/** Audit log only. Never authorization. */
export const REQUESTED_BY_HEADER = "x-codefox-requested-by";

/**
 * The requester's own signature (Cape full review, security M11): without it the owner's log named whoever the
 * header claimed. A header of its own rather than a wider main signature, so an owner that does not know it accepts
 * the request unchanged and neither end has to deploy first. Still audit only: it proves which name the consumer
 * attached, never that the name may read anything.
 */
export const REQUESTED_BY_SIGNATURE_HEADER = "x-codefox-requested-by-signature";

/** Closed set: these land in two products' logs. */
export const FILE_FETCH_CODES = [
  "bad_timestamp",
  "stale_request",
  "bad_signature",
  "unknown_app",
  "org_mismatch",
  "not_found",
  "not_exportable",
  "hash_mismatch",
  "too_large",
  "origin_mismatch",
  "transport_error",
  "http_error",
  "not_configured",
] as const;

export type FileFetchCode = (typeof FILE_FETCH_CODES)[number];

const CODES = new Set<string>(FILE_FETCH_CODES);

/**
 * The body slot carries the org, so a captured header can't be replayed for another tenant.
 * The owner must build the identical string.
 */
export function fileFetchPayload(
  timestamp: string,
  app: AppId,
  pathWithQuery: string,
  orgId: string,
): string {
  return signedGatewayPayload(timestamp, app, pathWithQuery, orgId);
}

/**
 * What the requester signature covers: the same request (timestamp, app, path, org) and the name. The prefix keeps it
 * from ever equalling a main signature's string.
 */
export function requestedByPayload(
  timestamp: string,
  app: AppId,
  pathWithQuery: string,
  orgId: string,
  requestedBy: string,
): string {
  return `requested-by.${fileFetchPayload(timestamp, app, pathWithQuery, orgId)}.${requestedBy}`;
}

export interface FetchFileOptions {
  ref: FileRef;
  app: AppId;
  /** Shared with `ref.app`. `null` → `not_configured`. */
  secret: string | null;
  /** Exact-origin pin for `ref.app` — required against SSRF, since `href` comes from a webhook. */
  origin: string | null;
  /** Audit log only. Never authorization. */
  requestedBy?: string | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export type FetchFileResult =
  | { ok: true; bytes: Uint8Array; contentType: string }
  | { ok: false; code: FileFetchCode };

/** Fetches and verifies the bytes hash to `ref.sha256`, so a swapped response is refused. */
export async function fetchFile(options: FetchFileOptions): Promise<FetchFileResult> {
  const {
    ref,
    app,
    secret,
    origin,
    requestedBy,
    fetchImpl = fetch,
    now = () => new Date(),
  } = options;
  if (!secret || !origin) return { ok: false, code: "not_configured" };
  if (ref.bytes > FILE_FETCH_MAX_BYTES) return { ok: false, code: "too_large" };

  let url: URL;
  let expected: URL;
  try {
    url = new URL(ref.href);
    expected = new URL(origin);
  } catch {
    return { ok: false, code: "transport_error" };
  }
  // Normalized origin compare, not a prefix match.
  if (url.origin !== expected.origin) return { ok: false, code: "origin_mismatch" };

  // Signed exactly as it will arrive; reconstructing would reorder params.
  const pathWithQuery = url.pathname + url.search;
  const timestamp = Math.floor(now().getTime() / 1000).toString();

  let response: Response;
  try {
    response = await fetchImpl(ref.href, {
      method: "GET",
      headers: {
        [TIMESTAMP_HEADER]: timestamp,
        [APP_HEADER]: app,
        [ORG_HEADER]: ref.orgId,
        [SIGNATURE_HEADER]: signBody(
          fileFetchPayload(timestamp, app, pathWithQuery, ref.orgId),
          secret,
        ),
        ...(requestedBy
          ? {
              [REQUESTED_BY_HEADER]: requestedBy,
              [REQUESTED_BY_SIGNATURE_HEADER]: signBody(
                requestedByPayload(timestamp, app, pathWithQuery, ref.orgId, requestedBy),
                secret,
              ),
            }
          : {}),
      },
      cache: "no-store",
      // Never follow a redirect: it would defeat the origin pin.
      redirect: "error",
      signal: AbortSignal.timeout(FILE_FETCH_TIMEOUT_MS),
    });
  } catch {
    // Never log the error object: it can carry redirect-chain URLs.
    return { ok: false, code: "transport_error" };
  }

  if (!response.ok) return { ok: false, code: await codeFromBody(response) };

  const body = await readCapped(response);
  if (body === null) return { ok: false, code: "too_large" };

  const digest = await sha256Hex(body);
  if (digest !== ref.sha256) return { ok: false, code: "hash_mismatch" };

  return {
    ok: true,
    bytes: body,
    contentType: response.headers.get("content-type") ?? ref.contentType,
  };
}

/**
 * Reads the body chunk by chunk and aborts past the cap (`arrayBuffer()` would allocate first).
 * `null` means over the cap.
 */
async function readCapped(response: Response): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > FILE_FETCH_MAX_BYTES) return null;

  const stream = response.body;
  if (!stream) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    return buffer.byteLength > FILE_FETCH_MAX_BYTES ? null : buffer;
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > FILE_FETCH_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** Claimed in a header, verified by the signature. */
export const APP_HEADER = "x-codefox-app";
/** Claimed in a header, verified by the signature. */
export const ORG_HEADER = "x-codefox-org";

export interface VerifyFileRequestInput {
  /** `url.pathname + url.search`, exactly as it arrived. */
  pathWithQuery: string;
  headers: {
    get(name: string): string | null;
  };
  /** Looked up by the claimed app, so one product's secret can't read another's files. */
  secretFor: (app: AppId) => string | null;
  allowedApps: readonly AppId[];
  now?: () => Date;
}

export type VerifyFileRequestResult =
  | {
      ok: true;
      app: AppId;
      orgId: string;
      requestedBy: string | null;
      /** The name came with a valid requester signature: the consumer attached it. Otherwise it is only claimed. */
      requestedByVerified: boolean;
    }
  | { ok: false; code: FileFetchCode; status: 400 | 401 | 403 };

/** Authenticates only; the owner still checks the object's org and exportability. */
export function verifyFileRequest(input: VerifyFileRequestInput): VerifyFileRequestResult {
  const { pathWithQuery, headers, secretFor, allowedApps, now = () => new Date() } = input;

  const app = headers.get(APP_HEADER);
  if (!app || !allowedApps.includes(app as AppId)) {
    return { ok: false, code: "unknown_app", status: 403 };
  }

  const timestamp = headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return { ok: false, code: "bad_timestamp", status: 401 };
  }
  const skew = Math.abs(Math.floor(now().getTime() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return { ok: false, code: "stale_request", status: 401 };
  }

  const orgId = headers.get(ORG_HEADER);
  if (!orgId) return { ok: false, code: "bad_signature", status: 401 };

  const secret = secretFor(app as AppId);
  // Reported as bad_signature so callers can't enumerate which apps have credentials.
  if (!secret) return { ok: false, code: "bad_signature", status: 401 };

  if (
    !verifySignature(
      fileFetchPayload(timestamp, app as AppId, pathWithQuery, orgId),
      secret,
      headers.get(SIGNATURE_HEADER),
    )
  ) {
    return { ok: false, code: "bad_signature", status: 401 };
  }

  const requestedBy = headers.get(REQUESTED_BY_HEADER);
  const requestedByVerified =
    requestedBy !== null &&
    verifySignature(
      requestedByPayload(timestamp, app as AppId, pathWithQuery, orgId, requestedBy),
      secret,
      headers.get(REQUESTED_BY_SIGNATURE_HEADER),
    );
  return { ok: true, app: app as AppId, orgId, requestedBy, requestedByVerified };
}

/** Lowercase hex, the form {@link FileRef.sha256} carries. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function codeFromBody(response: Response): Promise<FileFetchCode> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return "http_error";
  }
  const code = (body as { error?: unknown } | null)?.error;
  // Closed allowlist: an owner cannot inject arbitrary text into our logs.
  return typeof code === "string" && CODES.has(code) ? (code as FileFetchCode) : "http_error";
}
