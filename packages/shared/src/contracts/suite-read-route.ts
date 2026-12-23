/**
 * The whole of a product's `POST /api/suite/read`, except the person and the records (`answer`). A body that
 * cannot be read, or names another product's records, is refused before the token is looked at, and so before it
 * is spent. Every refusal is a code, never why.
 */

import { createReaderTokenVerifier, type ReaderTokenClaims, type ReaderTokenVerifier } from "../auth/reader-token.ts";
import { readJson } from "../http/body.ts";
import {
  buildSuiteMaterialAnswer,
  buildSuiteMaterialFindAnswer,
  buildSuiteReadAnswer,
  parseMaterialRef,
  parseSuiteMaterialRequest,
  parseSuiteReadRequest,
  readGranted,
  type SuiteGraphApp,
  type SuiteMaterial,
  type SuiteMaterialApp,
  type SuiteMaterialFindRequest,
  type SuiteMaterialReadRequest,
  type SuiteReadError,
  type SuiteReadRequest,
  type SuiteReadTarget,
} from "./suite-graph.ts";

/** The largest body read: 500 refs of at most 140 characters, with room to spare. */
export const SUITE_READ_MAX_BYTES = 128 * 1024;

/**
 * One per issuer for the process: a fresh one per request would forget every jti it saw. Null while there is no
 * issuer.
 */
export function readerVerifierFor(app: SuiteReadTarget, fetchImpl?: typeof fetch): (issuer: string | null | undefined) => ReaderTokenVerifier | null {
  let cached: { issuer: string; verify: ReaderTokenVerifier } | null = null;
  return (issuer) => {
    if (!issuer) return null;
    if (cached?.issuer !== issuer) cached = { issuer, verify: createReaderTokenVerifier({ issuer, appId: app, fetchImpl }) };
    return cached.verify;
  };
}

export interface AnswerSuiteReadOptions {
  app: SuiteGraphApp;
  /** This product's verifier, or null when it cannot answer at all (no issuer, no database): `503 not_configured`. */
  verify: ReaderTokenVerifier | null;
  /** Null refuses them (`401 unauthorized`: unknown here, switched off, or denied by the access feed). */
  answer: (claims: ReaderTokenClaims, request: SuiteReadRequest) => Promise<readonly unknown[] | null>;
  /** Told why a token was refused (the code only, for a log line). */
  onTokenRefused?: (code: string) => void;
}

const refuse = (error: SuiteReadError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function answerSuiteRead(request: Request, options: AnswerSuiteReadOptions): Promise<Response> {
  const { app, verify } = options;
  if (!verify) return refuse("not_configured", 503);
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!bearer) return refuse("unauthorized", 401);

  const body = await readJson(request, SUITE_READ_MAX_BYTES);
  if (!body.ok) return refuse("invalid_body", 400);
  const parsed = parseSuiteReadRequest(body.value, app);
  if (!parsed.ok) return refuse(parsed.error, 400);
  const ask = parsed.request;

  const token = await verify(bearer, { op: ask.op });
  if (!token.ok) {
    options.onTokenRefused?.(token.code);
    return refuse("unauthorized", 401);
  }
  const records = await options.answer(token.claims, ask);
  if (!records) return refuse("unauthorized", 401);
  return Response.json(buildSuiteReadAnswer(app, ask, records), { headers: { "cache-control": "no-store" } });
}

/** The largest material request read: a ref or a find, small. */
export const SUITE_MATERIAL_MAX_BYTES = 16 * 1024;

export interface AnswerSuiteMaterialOptions<R> {
  app: SuiteMaterialApp;
  /** This product's verifier, or null when it cannot answer at all: `503 not_configured`. */
  verify: ReaderTokenVerifier | null;
  /** The person the token names, as this product's reader; null refuses them (`401 unauthorized`). */
  reader: (claims: ReaderTokenClaims) => Promise<R | null>;
  /** The records a find of material lists for the reader; the shared builder keeps only what was asked. */
  find: (reader: R, request: SuiteMaterialFindRequest) => Promise<readonly unknown[]>;
  /** One piece of material as the reader may have it now (its ref already one of this product's), or null for a no. */
  read: (reader: R, ref: { type: string; id: string }, request: SuiteMaterialReadRequest) => Promise<unknown>;
  /** Runs when a read's answer holds material, before it leaves (an access log line). */
  beforeMaterial?: (reader: R, material: SuiteMaterial, claims: ReaderTokenClaims) => Promise<void>;
  /**
   * For a product the graph reads too: a token whose asker is not granted `material` is answered by the graph's
   * contract. Absent, only material is answered.
   */
  graph?: { app: SuiteGraphApp; answer: (reader: R, request: SuiteReadRequest) => Promise<readonly unknown[]> };
  /** Told why a token was refused (the code only, for a log line). */
  onTokenRefused?: (code: string) => void;
}

/**
 * The material contract, in the same order as {@link answerSuiteRead}. The token's asker's grant (`readGranted`)
 * decides which contract a body is read by.
 */
export async function answerSuiteMaterial<R>(request: Request, options: AnswerSuiteMaterialOptions<R>): Promise<Response> {
  const { app, verify, graph } = options;
  if (!verify) return refuse("not_configured", 503);
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!bearer) return refuse("unauthorized", 401);

  // The largest body: a material request is small; the graph's may_see carries up to 500 refs.
  const body = await readJson(request, graph ? SUITE_READ_MAX_BYTES : SUITE_MATERIAL_MAX_BYTES);
  if (!body.ok) return refuse("invalid_body", 400);
  const material = parseSuiteMaterialRequest(body.value, app);
  const graphAsk = graph ? parseSuiteReadRequest(body.value, graph.app) : null;
  const op = graphAsk?.ok ? graphAsk.request.op : material.ok ? material.request.op : null;
  if (!op) return refuse("invalid_body", 400);

  const token = await verify(bearer, { op });
  if (!token.ok) {
    options.onTokenRefused?.(token.code);
    return refuse("unauthorized", 401);
  }
  const reader = await options.reader(token.claims);
  if (reader === null) return refuse("unauthorized", 401);

  const ok = (answer: unknown) => Response.json(answer, { headers: { "cache-control": "no-store" } });
  if (graph && !readGranted(token.claims.azp, "material", app)) {
    if (!graphAsk?.ok) return refuse("invalid_body", 400);
    return ok(buildSuiteReadAnswer(graph.app, graphAsk.request, await graph.answer(reader, graphAsk.request)));
  }
  if (!material.ok) return refuse("invalid_body", 400);
  const ask = material.request;
  if (ask.op === "find") return ok(buildSuiteMaterialFindAnswer(app, ask, await options.find(reader, ask)));
  const ref = parseMaterialRef(app, ask.ref);
  const answer = buildSuiteMaterialAnswer(ask, ref ? await options.read(reader, ref, ask) : null);
  if (answer.material) await options.beforeMaterial?.(reader, answer.material, token.claims);
  return ok(answer);
}
