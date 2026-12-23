import { sql } from "drizzle-orm";
import type { ReaderTokenClaims, ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import { parseRecordRef, recordPath, recordRef, type SuiteReadRequest, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { answerSuiteRead, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { admittedByFeed } from "@/lib/access/feed";
import { recordReadPredicate } from "@/lib/access/predicate";
import { apiRead } from "@/lib/api/operations";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { rolesOf } from "@/lib/core/roles";
import { searchRecords } from "@/lib/core/search/search";
import type { Id } from "@/lib/core/types";
import { rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { hexOf, isUuid } from "@/lib/ids";

/**
 * Library asks, as one person, which records they may see (`may_see`) or finds a few by words (`find`).
 * `answerSuiteRead` checks and spends the reader-bound token Admin minted.
 * - The reader is the principal `app_user_id` names, never by address, and a guest grant never borrows a
 * member. Anyone else is answered nothing.
 * - Every record passes `recordReadPredicate`; `find` is the app's own search.
 * - Only the title, the stage (where the reader may see it), the display id and the page's address leave.
 * Ids travel without hyphens: the contract's refs hold none.
 */

const SECHURA_APP = "sechura" as const;

const verifierFor = readerVerifierFor(SECHURA_APP);

/** Null while this install does not sign in through Admin. */
export function suiteReadVerifier(): ReaderTokenVerifier | null {
  return verifierFor(codefoxAuthConfig()?.issuer ?? null);
}

/** A wire id is 32 hex characters. */
const uuidOf = (hex: string): Id => hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

/** Null for anyone Sechura does not let in. */
async function suiteReader(claims: ReaderTokenClaims): Promise<Actor | null> {
  const id = claims.app_user_id;
  if (!isUuid(id)) return null;
  const actor = await withReadSnapshot((tx) => loadActor(tx, id, { channel: "suite", recentAuth: false, credentialId: null, scope: "read" }).catch(() => null));
  const p = actor?.principal;
  if (!p || p.deactivatedAt || !["member", "guest", "agent"].includes(p.kind)) return null;
  // A guest grant in the signed token holds before the next feed poll.
  if (claims.app_role === "guest" && p.kind !== "guest") return null;
  return (await admittedByFeed(id, p.kind)) ? actor : null;
}

/** In the order asked; one the reader cannot read, or that is not there, is left out. */
async function recordsFor(tx: Tx, scope: AccessScope, ids: readonly Id[], origin: string): Promise<SuiteRecord[]> {
  if (!ids.length) return [];
  const ws = scope.actor.principal.workspaceId;
  const idList = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
  const typed = await rows<{ id: Id; object_type_id: Id }>(tx, sql`SELECT id, object_type_id FROM record_index WHERE workspace_id = ${ws} AND id = ANY(${idList})`);
  const byType = new Map<Id, Id[]>();
  for (const r of typed) byType.set(r.object_type_id, [...(byType.get(r.object_type_id) ?? []), r.id]);
  const found = new Map<Id, SuiteRecord>();
  for (const [typeId, mine] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    // A hidden status field gives none.
    const status = rolesOf(defs, scope.rules.hidden).status;
    const stages = status ? defs.stages.get(status.id) ?? [] : [];
    const seen = await rows<{ id: Id; title: string; number: string; stage: Id | null }>(tx, sql`
      SELECT r.id, r.title, r.number::text AS number, ${status?.columnName ? sql`r.${ident(status.columnName)}` : sql`NULL::uuid`} AS stage
      FROM ${ident(defs.tableName)} r
      WHERE r.id = ANY(ARRAY[${sql.join(mine.map((i) => sql`${i}`), sql`, `)}]::uuid[]) AND ${recordReadPredicate(scope, defs, "r")}`);
    for (const r of seen) {
      const ref = { app: SECHURA_APP, type: "record", id: hexOf(r.id) };
      const stage = stages.find((s) => s.id === r.stage);
      const displayId = `${defs.numberPrefix}-${r.number}`;
      found.set(r.id, {
        ref: recordRef(ref),
        title: r.title.trim().slice(0, 300) || displayId,
        detail: (stage ? `${stage.label} · ${displayId}` : displayId).slice(0, 300),
        url: `${origin}${recordPath(ref)!}`,
        ...(stage ? { state: stage.category } : {}),
      });
    }
  }
  return ids.flatMap((id) => found.get(id) ?? []);
}

async function answer(actor: Actor, request: SuiteReadRequest, origin: string): Promise<SuiteRecord[]> {
  return apiRead(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    if (request.op === "find") {
      const hits = (await searchRecords(tx, actor, { q: request.q, limit: request.limit })).hits;
      return recordsFor(tx, scope, hits.map((h) => h.recordId), origin);
    }
    const ids = request.refs.flatMap((r) => parseRecordRef(SECHURA_APP, r)?.id ?? []).map(uuidOf);
    return recordsFor(tx, scope, [...new Set(ids)], origin);
  });
}

/**
 * 503 with no issuer; 401 for a missing or refused token; 400 for a body it cannot read; otherwise the
 * answer, empty for a person Sechura does not let read.
 */
export function serveSuiteRead(req: Request, verify: ReaderTokenVerifier | null = suiteReadVerifier(), origin: string = env().BASE_URL): Promise<Response> {
  return answerSuiteRead(req, {
    app: SECHURA_APP,
    verify,
    answer: async (claims, request) => {
      const reader = await suiteReader(claims);
      return reader ? answer(reader, request, origin) : [];
    },
    onTokenRefused: (code) => console.warn(`[suite-read] token refused: ${code}`),
  });
}
