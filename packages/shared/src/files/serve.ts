/**
 * Serving a file to another product, in this order: no paired reader is `not_configured`, before the request is
 * read; `verifyFileRequest` with the secret of the app the request names, so one peer's credential cannot read
 * another's files; the signed organisation must be this instance's; then the owner's own `resolve`.
 * Always `private, no-store` (a cached copy stays readable after the owner stops serving it), `nosniff`, a
 * sandboxing CSP and {@link contentDisposition}. A refusal is a code, never prose: it lands in the peer's logs.
 */

import type { AppId } from "../contracts/events.ts";
import { verifyFileRequest, type FileFetchCode } from "../contracts/files.ts";

/**
 * A plain-ASCII `filename` for old clients and the RFC 5987 `filename*`. Line breaks, quotes and backslashes never
 * reach the plain form, so a name cannot end the header early.
 */
export function contentDisposition(name: string, kind: "attachment" | "inline" = "attachment"): string {
  const clean = name.replace(/[\r\n]/g, " ").trim() || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export type ServeDecision =
  | {
      ok: true;
      body: Uint8Array | ReadableStream<Uint8Array>;
      /** In bytes: sent as `content-length`. */
      size: number;
      contentType: string;
      filename: string;
      disposition?: "attachment" | "inline";
    }
  | { ok: false; code: Extract<FileFetchCode, "not_found" | "not_exportable" | "org_mismatch"> };

const STATUS: Partial<Record<FileFetchCode, number>> = { not_configured: 503, not_found: 404 };

/** A refusal, as every owner answers one. */
export function refuseFile(code: FileFetchCode, status = STATUS[code] ?? 403): Response {
  return Response.json({ error: code }, { status, headers: { "cache-control": "no-store" } });
}

export interface ServeSuiteFileOptions {
  request: Request;
  /** The object the path names, from the route's params. */
  objectId: string;
  /** Each app that may fetch, with its pair's secret; an app whose secret is unset is not a reader. */
  readers: Partial<Record<AppId, string | null | undefined>>;
  /** This instance's organisation, as it stamps its own `FileRef`s. */
  orgId: string;
  resolve: (ask: { objectId: string; app: AppId; requestedBy: string | null }) => Promise<ServeDecision>;
  now?: () => Date;
  /** One line per file served, with the object id and the peer only; defaults to `console.info`. */
  log?: (line: string) => void;
}

export async function serveSuiteFile(options: ServeSuiteFileOptions): Promise<Response> {
  const { request, objectId, orgId, resolve, now, log = (line) => console.info(line) } = options;
  const readers = Object.entries(options.readers).filter((e): e is [AppId, string] => !!e[1]);
  if (!readers.length) return refuseFile("not_configured");
  const secrets = new Map(readers);

  const url = new URL(request.url);
  const verified = verifyFileRequest({
    pathWithQuery: url.pathname + url.search,
    headers: request.headers,
    secretFor: (app) => secrets.get(app) ?? null,
    allowedApps: [...secrets.keys()],
    now,
  });
  if (!verified.ok) return refuseFile(verified.code, verified.status);
  if (verified.orgId !== orgId) return refuseFile("org_mismatch");

  const decided = await resolve({ objectId, app: verified.app, requestedBy: verified.requestedBy });
  if (!decided.ok) return refuseFile(decided.code);

  log(`[files] served ${objectId} to ${verified.app}` + (verified.requestedBy ? ` for ${verified.requestedBy}` : ""));
  return new Response(decided.body instanceof Uint8Array ? new Uint8Array(decided.body) : decided.body, {
    headers: {
      "content-type": decided.contentType,
      "content-length": String(decided.size),
      "content-disposition": contentDisposition(decided.filename, decided.disposition),
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
    },
  });
}
