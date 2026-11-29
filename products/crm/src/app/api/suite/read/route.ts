import { buildSuiteReadAnswer, parseSuiteReadRequest, type SuiteReadError } from "@codefox/shared/contracts/suite-graph.ts";
import { codefoxAuthConfig } from "@/config/env";
import { db } from "@/db/client";
import { findRecords } from "@/modules/suite-read/find";
import { maySee } from "@/modules/suite-read/may-see";
import { resolveReader } from "@/modules/suite-read/person";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/suite/read: the suite graph's `find` and `may_see` (Library phase
 * 4, `@codefox/shared/contracts/suite-graph.ts`), answered for one person.
 *
 * The bearer is a reader-bound token Codefox Admin minted for that person,
 * this product and the body's operation (`@codefox/shared/auth/reader-token.ts`),
 * verified by `resolveReader`, which also finds the person strictly by
 * `app_user_id`, refuses one switched off here, and asks Admin's access
 * decision. In the Next app, not the MCP process, which is a separate server.
 *
 * Off (503) while central sign-in is not configured: there is no issuer to
 * trust. A body that does not parse, or names another product's records, is
 * `invalid_body`; any token or person refusal is `unauthorized`, never why.
 * The answer holds only what was asked, through the shared builder, so a
 * record left out is a no and Library never learns which kind.
 */

/** 500 refs of at most 140 characters, with room for the envelope. */
const MAX_BODY_CHARS = 100_000;

const refuse = (error: SuiteReadError, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  if (!codefoxAuthConfig()) return refuse("not_configured", 503);
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!bearer) return refuse("unauthorized", 401);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const parsed = parseSuiteReadRequest(body, "fennec");
  if (!parsed.ok) return refuse(parsed.error, 400);
  const { request: ask } = parsed;
  const reader = await resolveReader(bearer, ask.op);
  if (!reader) return refuse("unauthorized", 401);
  const records = ask.op === "find" ? await findRecords(db, reader, ask) : await maySee(db, reader, ask);
  return Response.json(buildSuiteReadAnswer("fennec", ask, records), { headers: { "cache-control": "no-store" } });
}
