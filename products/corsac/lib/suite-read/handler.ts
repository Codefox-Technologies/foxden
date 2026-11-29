import { createReaderTokenVerifier, type ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import {
  buildSuiteReadAnswer,
  parseRecordRef,
  parseSuiteReadRequest,
  type SuiteReadError,
  type SuiteRecordRef,
} from "@codefox/shared/contracts/suite-graph.ts";
import { db, type DbOrTx } from "@/lib/db/client";
import { findDocuments } from "./find";
import { maySeeDocuments } from "./may-see";
import { suiteReader } from "./person";

/**
 * POST /api/suite/read (`app/api/suite/read/route.ts`): Vulpes Library asks,
 * as one person, which Corsac documents they may see (`may_see`), or for a few
 * by title (`find`), with a reader-bound token Codefox Admin minted for that
 * person, this product and that one operation
 * (`@codefox/shared/auth/reader-token.ts`).
 *
 * - **Off (503 `not_configured`) until CODEFOX_AUTH_ISSUER is set**: the token
 *   is verified against that issuer's keys, and there is nothing else to trust.
 * - **The body names the operation, the token must name the same one,** and it
 *   is spent here: a second use, another product's token, a sign-in assertion
 *   or a suite MCP token are all `unauthorized`.
 * - **The person is Corsac's own** (`suiteReader`): by id, switched on, and let
 *   through by the access feed. Anyone else sees nothing.
 * - **The answer holds only what was asked**, through the shared builder; a
 *   document left out is a no, and Library never learns why.
 */

const MAX_BODY_CHARS = 64_000;

export interface SuiteReadHandlerOptions {
  /** CODEFOX_AUTH_ISSUER, or null while central sign-in is not configured. */
  issuer: () => string | null;
  /** Where Corsac's pages are (BASE_URL): each record's URL. */
  origin: () => string;
  fetchImpl?: typeof fetch;
  decide?: Parameters<typeof suiteReader>[2];
  dbx?: DbOrTx;
}

const refuse = (error: SuiteReadError, status: number) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export function createSuiteReadHandler(opts: SuiteReadHandlerOptions): (request: Request) => Promise<Response> {
  // One verifier per issuer for the process: it holds the JWKS cache and the spent jtis.
  let verifier: { issuer: string; verify: ReaderTokenVerifier } | null = null;

  return async (request) => {
    const issuer = opts.issuer();
    if (!issuer) return refuse("not_configured", 503);
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (!bearer) return refuse("unauthorized", 401);
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return refuse("invalid_body", 400);
    }
    const parsed = parseSuiteReadRequest(body, "corsac");
    if (!parsed.ok) return refuse(parsed.error, 400);
    const read = parsed.request;

    if (verifier?.issuer !== issuer) {
      verifier = { issuer, verify: createReaderTokenVerifier({ issuer, appId: "corsac", fetchImpl: opts.fetchImpl }) };
    }
    const verified = await verifier.verify(bearer, { op: read.op });
    if (!verified.ok) return refuse("unauthorized", 401);

    const dbx = opts.dbx ?? db;
    const reader = await suiteReader(dbx, verified.claims.app_user_id, opts.decide);
    const origin = opts.origin();
    const records = !reader
      ? []
      : read.op === "find"
        ? await findDocuments(dbx, reader, read.q, read.limit, origin)
        : await maySeeDocuments(
            dbx,
            reader,
            read.refs.map((r) => parseRecordRef("corsac", r)).filter((r): r is SuiteRecordRef => r !== null),
            origin,
          );
    return Response.json(buildSuiteReadAnswer("corsac", read, records), { headers: { "cache-control": "no-store" } });
  };
}
