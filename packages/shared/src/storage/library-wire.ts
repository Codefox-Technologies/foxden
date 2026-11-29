/**
 * The wire between a product and Library's object store: every product's
 * file bytes live in Library, under `/api/suite/objects/<key>`, scoped to the product that wrote them.
 *
 * A request is signed with the product's `files:<app>` link secret (`suiteLink`, from the box key) over the
 * method, the path, the time and, for a write, the SHA-256 of the body. Library stages the body against that
 * hash, so a signature can never carry other bytes. Nothing here reads the environment or the network; the client
 * (`library.ts`) and Library's route both build on it.
 */

import { signBody, SIGNATURE_HEADER, verifySignature } from "../contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "../contracts/feed-client.ts";
import { APP_HEADER } from "../contracts/files.ts";
import type { AppId } from "../contracts/events.ts";

export const OBJECTS_PATH = "/api/suite/objects/";

/** The hex SHA-256 of a write's body; part of what is signed. */
export const CONTENT_SHA256_HEADER = "x-codefox-content-sha256";

export { LIBRARY_OBJECT_APPS, isLibraryObjectApp, filesLinkPurpose, type LibraryObjectApp } from "./library-apps.ts";
import { isLibraryObjectApp, type LibraryObjectApp } from "./library-apps.ts";

/** The same key rule every product's local store has always enforced, so a key that worked still works. */
const KEY_RE = /^[a-zA-Z0-9_\-./]+$/;
export const MAX_KEY_LENGTH = 512;

export function isObjectKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    KEY_RE.test(key) &&
    !key.includes("..") &&
    !key.startsWith("/")
  );
}

export type ObjectMethod = "GET" | "HEAD" | "PUT" | "DELETE";

/** What is signed. The `objects.` prefix keeps it from ever equalling another rail's string. */
export function objectRequestPayload(
  timestamp: string,
  app: string,
  method: ObjectMethod,
  path: string,
  contentSha256: string,
): string {
  return `objects.${timestamp}.${app}.${method}.${path}.${contentSha256 || "-"}`;
}

export function signObjectRequest(input: {
  app: AppId;
  method: ObjectMethod;
  path: string;
  secret: string;
  contentSha256?: string;
  now?: Date;
}): Record<string, string> {
  const timestamp = Math.floor((input.now ?? new Date()).getTime() / 1000).toString();
  const sha = input.contentSha256 ?? "";
  return {
    [APP_HEADER]: input.app,
    [TIMESTAMP_HEADER]: timestamp,
    ...(sha ? { [CONTENT_SHA256_HEADER]: sha } : {}),
    [SIGNATURE_HEADER]: signBody(objectRequestPayload(timestamp, input.app, input.method, input.path, sha), input.secret),
  };
}

export type ObjectRequestRefusal = "not_configured" | "unknown_app" | "bad_timestamp" | "stale_request" | "bad_signature" | "bad_key";

export type VerifiedObjectRequest =
  | { ok: true; app: LibraryObjectApp; key: string; contentSha256: string | null }
  | { ok: false; code: ObjectRequestRefusal; status: 400 | 401 | 403 | 503 };

/**
 * Library's half: which product, which key, and that the product's own secret signed exactly this request. The
 * secret is looked up by the claimed product, so one product's secret never reaches another's objects.
 */
export function verifyObjectRequest(input: {
  method: ObjectMethod;
  /** The request's pathname, exactly as it arrived. */
  path: string;
  headers: { get(name: string): string | null };
  secretFor: (app: LibraryObjectApp) => string | null;
  now?: Date;
}): VerifiedObjectRequest {
  const app = input.headers.get(APP_HEADER);
  if (!app || !isLibraryObjectApp(app)) return { ok: false, code: "unknown_app", status: 403 };
  const secret = input.secretFor(app);
  if (!secret) return { ok: false, code: "not_configured", status: 503 };

  const timestamp = input.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return { ok: false, code: "bad_timestamp", status: 401 };
  const skew = Math.abs(Math.floor((input.now ?? new Date()).getTime() / 1000) - Number(timestamp));
  if (skew > DEFAULT_MAX_SKEW_SECONDS) return { ok: false, code: "stale_request", status: 401 };

  const sha = input.headers.get(CONTENT_SHA256_HEADER) ?? "";
  if (sha && !/^[0-9a-f]{64}$/.test(sha)) return { ok: false, code: "bad_signature", status: 401 };
  if (input.method === "PUT" && !sha) return { ok: false, code: "bad_signature", status: 401 };
  const payload = objectRequestPayload(timestamp, app, input.method, input.path, sha);
  if (!verifySignature(payload, secret, input.headers.get(SIGNATURE_HEADER))) {
    return { ok: false, code: "bad_signature", status: 401 };
  }

  if (!input.path.startsWith(OBJECTS_PATH)) return { ok: false, code: "bad_key", status: 400 };
  let key: string;
  try {
    key = decodeURIComponent(input.path.slice(OBJECTS_PATH.length));
  } catch {
    return { ok: false, code: "bad_key", status: 400 };
  }
  if (!isObjectKey(key)) return { ok: false, code: "bad_key", status: 400 };
  return { ok: true, app, key, contentSha256: sha || null };
}

/** The path for a key. Each segment is encoded, so the path signed is the path that arrives. */
export function objectPath(key: string): string {
  return OBJECTS_PATH + key.split("/").map(encodeURIComponent).join("/");
}
