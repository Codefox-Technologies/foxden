import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod/v4";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import type { ReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import { SUITE_MATERIAL_LIMITS, type SuiteMaterial, type SuiteMaterialFindRequest, type SuiteRecord } from "@codefox/shared/contracts/suite-graph.ts";
import { answerSuiteMaterial, readerVerifierFor } from "@codefox/shared/contracts/suite-read-route.ts";
import { formatDate } from "@codefox/shared/format/index.ts";
import { decideAccess } from "@/lib/access/feed";
import { logAccess } from "@/lib/admin/access-log";
import { judge } from "@/lib/ai/facts";
import { readAiPolicy } from "@/lib/ai/policy";
import { redactLane } from "@/lib/ai/redact";
import { customerCallSql, fennecLinkOnSql, neverSendSql } from "@/lib/calls/customer";
import { agentNameSql, CALL_SEARCH_DAYS, visibleSql, type Viewer } from "@/lib/calls/query";
import { transcriptFor } from "@/lib/calls/transcript";
import { codefoxAuthConfig, env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { capeOrigin } from "@/lib/fennec/settings";
import { tenantZone } from "@/lib/reports/reporting-zone";
import { soleTenantId } from "@/lib/worklist/query";

/**
 * Cape as a target of the suite graph, for another product's studio (`@codefox/shared/contracts/suite-graph.ts`, its `material`
 * read): the studio asks, as one person, for the calls that person may open (`find`, by the other party's name and by time)
 * and for one call's transcript and summary (`material`). The bearer is a reader-bound token Foxden Admin minted for that
 * person, for Cape and that one operation; the shared verifier checks all of it (the asker's grant included) and single use.
 *
 * What is Cape's:
 *
 *  - **Who the reader is**: the `users` row named by `app_user_id`, never by email, active, and allowed by the access
 *    feed, as a suite MCP call's person is (`lib/mcp/server.ts`). Their role and team lead flag make call detail's viewer.
 *  - **What they may open**: call detail's own rule, `visibleSql` (a manager or team lead every call, anyone else a call
 *    they had an agent leg on), within the instance's one tenant: people carry no tenant, so with more than one Cape
 *    does not guess whose a person is and answers nothing (`soleTenantId`, as every tenant screen refuses).
 *  - **What may leave Cape**: Cape's own rule for a call another product hears of (`lib/calls/customer.ts`): a
 *    customer's call (`customerCallSql`; never an internal one, the other party one of the instance's own lines) that
 *    closed while its client's Fennec link was on (`fennecLinkOnSql`, the one switch that lets a client's calls leave
 *    Cape), and never one whose number is on the "never send to AI" list (`neverSendSql`).
 *  - **What may go to AI**: the studio drafts with AI, so a call is offered only while Cape would send it to a model
 *    itself, judged now as its summary job judges a call before the send (`lib/ai/analyze.ts`): the tenant's policy
 *    summarises (`readAiPolicy`), and `judge` (`lib/ai/facts.ts`, Cape's one reading of "may this call go to AI now":
 *    transcription on, the line's and every visited queue's AI switch, not held for review, the never-send list, and the
 *    recording's own checks) finds the segment it would read eligible. And only redacted text: with the policy's
 *    redaction off no call is offered (Cape keeps no per-call record of it, so a transcript may hold numbers as heard),
 *    and every lane is redacted again before it leaves (`redactLane`), as the summary job does before a model sees one.
 *  - **What it says**: "Call with <the other party>, <date>", the other party being the lead a list call dialled, else
 *    Fennec's person on the number (the one a click-to-call named, or its only match); with neither, "A call, <date>",
 *    never the number; the agent's name beside it; the call's page on Cape's own origin. A call's material is its
 *    newest transcript and that revision's summary (`transcriptFor`, call detail's read), each lane a speaker (the
 *    agent's lane the company's own, the customer's lane outside when Cape knows who they are), every line as stored
 *    and redacted again, redaction marks and all.
 *
 * Find and material go through the same query and the same judgement of each call (`offered`), so a call a find lists
 * is one material answers. Every material read is in the access log
 * (`call.suite_read`) under the reader's name before it is answered, as call detail's view is. Every refusal says
 * nothing about why: a call left out of a find is a no, and a material read the reader may not open answers null. Off
 * until Foxden Admin's issuer is set (503): nothing on a box without that studio calls it.
 */

const APP = "cape" as const;
const L = SUITE_MATERIAL_LIMITS;
const email = z.string().email().max(320);

const verifierFor = readerVerifierFor(APP);

/** The process's verifier, or null when this box has no central issuer. Keyed on the issuer, so a changed env gets its own. */
export function suiteReadVerifier(e: Env = env()): ReaderTokenVerifier | null {
  return verifierFor(codefoxAuthConfig(e)?.issuer);
}

/** The person a verified token names, as call detail's viewer, or null: unknown, switched off, or denied by the access feed. */
async function readerOf(appUserId: string): Promise<Viewer | null> {
  const [row] = await db.select({ id: users.id, role: users.role, teamLead: users.teamLead }).from(users)
    .where(and(eq(users.id, appUserId), isNull(users.deactivatedAt))).limit(1);
  if (!row || !logAccessDecision(row.id, await decideAccess(row.id))) return null;
  return { id: row.id, role: row.role, teamLead: row.teamLead };
}

type Head = { id: string; started_at: Date; agent_name: string | null; caller_e164: string | null; caller_class: string | null;
  other_name: string | null; other_company: string | null; other_email: string | null; segment_id: string | null };

/** Who Cape holds for the other party: the lead a list call dialled, else Fennec's person on a presented number. */
const otherNameSql = sql`COALESCE(NULLIF(btrim(ld.name), ''), NULLIF(btrim(ct.name), ''))`;

/**
 * The calls of the tenant the viewer may open and Cape lets leave, with who was on them and the segment call detail
 * shows (the newest, as `transcriptFor` reads it), newest first: the one query behind find and material.
 */
function heads(viewer: Viewer, tenantId: string, where: SQL, limit: number, offset: number) {
  return db.execute<Head>(sql`
    SELECT i.id, i.started_at, ${agentNameSql} AS agent_name, cn.e164 AS caller_e164, cn.number_class AS caller_class,
      ${otherNameSql} AS other_name,
      CASE WHEN NULLIF(btrim(ld.name), '') IS NOT NULL THEN ld.company ELSE ct.company END AS other_company,
      CASE WHEN NULLIF(btrim(ld.name), '') IS NOT NULL THEN ld.email END AS other_email,
      (SELECT s.id FROM recordings r JOIN recording_segments s ON s.recording_id = r.id WHERE r.interaction_id = i.id
        ORDER BY s.created_at DESC LIMIT 1) AS segment_id
    FROM interactions i
    LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    -- The call's newest attempt, as lib/calls/suite-facts.ts reads it: a list call names the lead it dialled.
    LEFT JOIN LATERAL (SELECT a.source, a.source_ref FROM outbound_attempts a WHERE a.interaction_id = i.id ORDER BY a.created_at DESC LIMIT 1) att ON TRUE
    LEFT JOIN leads ld ON att.source = 'list' AND ld.id = att.source_ref AND ld.tenant_id = i.tenant_id AND ld.client_id = i.client_id
    -- Fennec's person on the number: the one a click-to-call named, else the number's only match (two people on one
    -- number is never a guess, R2).
    LEFT JOIN LATERAL (SELECT p->>'name' AS name, p->>'company' AS company FROM contact_matches m CROSS JOIN LATERAL jsonb_array_elements(m.matches) p
      WHERE m.client_id = i.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented'
        AND CASE WHEN att.source = 'fennec' THEN p->>'contactId' = att.source_ref ELSE jsonb_array_length(m.matches) = 1 END
      LIMIT 1) ct ON TRUE
    WHERE i.tenant_id = ${tenantId} AND ${visibleSql(viewer)} AND ${where}
      -- Cape's rule for a call another product hears of (lib/calls/customer.ts): a customer's, closed while its client's
      -- Fennec link was on, its number not on the never-send list.
      AND ${customerCallSql(env().CAPE_TEST_ONLY_SELF_DIAL_E164 ?? null)}
      AND EXISTS (SELECT 1 FROM fennec_links f WHERE f.client_id = i.client_id AND ${fennecLinkOnSql})
      AND NOT ${neverSendSql}
    ORDER BY i.started_at DESC, i.id LIMIT ${limit} OFFSET ${offset}`);
}

/** A find judges at most this many pages of calls (each its `limit` long) before it answers with what it has. */
const FIND_PAGES = 5;

/**
 * The calls `heads` gives that Cape lets go to AI now, newest first, up to `limit`: the one decision behind find and
 * material. Cape's AI rule is its own TypeScript, asked of each call after the query, as its summary job asks it before
 * a send (`lib/ai/analyze.ts`): the tenant's policy summarises (and redacts, or no call goes), and `judge` finds the
 * call's segment eligible now. A verdict is never kept from an earlier moment.
 */
async function offered(viewer: Viewer, tenantId: string, where: SQL, limit: number): Promise<Head[]> {
  const policy = await readAiPolicy(db, tenantId);
  if (!policy?.summarise || !policy.redact) return [];
  const out: Head[] = [];
  for (let page = 0; page < FIND_PAGES && out.length < limit; page++) {
    const rows = await heads(viewer, tenantId, where, limit, page * limit);
    for (const h of rows) if (out.length < limit && h.segment_id && (await judge(db, h.segment_id))?.verdict.eligible) out.push(h);
    if (rows.length < limit) break;
  }
  return out;
}

/**
 * `q` against what the title names: the other party's name (any case, LIKE's own characters taken literally). A caller's
 * number is never in an answer, so it is never matched either.
 */
function matchSql(q: string): SQL {
  const text = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return sql`(${otherNameSql} ILIKE ${text})`;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const words = (s: string | null | undefined, n: number) => (s?.trim() ? clip(s.trim(), n).trim() : null);
const callUrl = (base: string, id: string) => `${base}/calls/${encodeURIComponent(id)}`;

/** The other party as the title names them: a name Cape holds, never their number (another product reads it). */
function otherParty(h: Head): string | null {
  return words(h.other_name, L.name);
}

function titleOf(h: Head, zone: string): string {
  const who = otherParty(h);
  const day = formatDate(h.started_at, { timeZone: zone });
  return clip(who ? `Call with ${who}, ${day}` : `A call, ${day}`, L.title);
}

/** The call has a transcript to read: `transcriptFor`'s own choice (the newest segment, its latest revision) is live. */
const transcribedSql = sql`EXISTS (SELECT 1 FROM (SELECT s.id, s.deleted_at FROM recordings r JOIN recording_segments s ON s.recording_id = r.id
      WHERE r.interaction_id = i.id ORDER BY s.created_at DESC LIMIT 1) g
    JOIN LATERAL (SELECT tr.deleted_at FROM transcripts tr WHERE tr.segment_id = g.id ORDER BY tr.revision DESC LIMIT 1) t ON t.deleted_at IS NULL
    WHERE g.deleted_at IS NULL)`;

/** Calls the reader may open and Cape offers that have a transcript, by `since` (the call's start) and/or `q`, newest first, each with its start. */
async function findCalls(viewer: Viewer, tenantId: string, request: SuiteMaterialFindRequest, base: string): Promise<SuiteRecord[]> {
  const where = sql.join([
    transcribedSql,
    request.since ? sql`i.started_at >= ${new Date(request.since).toISOString()}::timestamptz` : sql`TRUE`,
    // A search by name reads Cape's search window, as the calls list's does (`CALL_SEARCH_DAYS`).
    request.q ? sql`i.started_at >= now() - make_interval(days => ${CALL_SEARCH_DAYS}) AND ${matchSql(request.q)}` : sql`TRUE`,
  ], sql` AND `);
  const rows = await offered(viewer, tenantId, where, request.limit);
  if (!rows.length) return [];
  const zone = await tenantZone(tenantId);
  return rows.map((h) => ({ ref: `call/${h.id}`, title: titleOf(h, zone), detail: words(h.agent_name, 300), url: callUrl(base, h.id),
    at: new Date(h.started_at).toISOString() }));
}

/**
 * One call as the reader may open it now, or null (not theirs, not this tenant's, not one Cape lets leave or go to AI
 * now, no such call, or no transcript): its title, start, page, summary, a speaker per lane that spoke, and every line
 * in time order, redacted again, cut to the contract's limits (and then it says so).
 */
async function readCall(viewer: Viewer, tenantId: string, id: string, base: string): Promise<{ material: SuiteMaterial; transcriptId: string } | null> {
  const [head] = await offered(viewer, tenantId, sql`i.id = ${id}`, 1);
  if (!head) return null;
  const read = await transcriptFor(viewer, id);
  // Only the segment that was judged: a newer one since is judged on the next read.
  if (!read || read.segmentId !== head.segment_id) return null;
  const known = words(head.other_name, L.name);
  const company = words(head.other_company, L.name);
  const address = head.other_email?.trim() && email.safeParse(head.other_email.trim()).success ? head.other_email.trim() : null;
  const speakers: SuiteMaterial["speakers"] = [];
  const said: { speaker: string; startMs: number; text: string }[] = [];
  for (const lane of read.transcript.lanes) {
    if (!lane.lines.length || speakers.length >= L.speakers) continue;
    const speaker = lane.role === "agent"
      ? { id: `s${speakers.length + 1}`, name: words(head.agent_name, L.name) ?? "The agent", side: "ours" as const }
      : known
        ? { id: `s${speakers.length + 1}`, name: known, ...(address ? { email: address } : {}), ...(company ? { company } : {}), side: "outside" as const }
        : { id: `s${speakers.length + 1}`, name: "The caller", side: "unknown" as const };
    speakers.push(speaker);
    // Redacted again, the lane read as one stream, whatever was stored: as Cape's summary job does before a model sees it.
    const { texts } = redactLane(lane.lines);
    lane.lines.forEach((line, i) => said.push({ speaker: speaker.id, startMs: line.startMs, text: texts[i] }));
  }
  // In time order; a stable sort keeps the lanes' own order for two lines at the same moment.
  said.sort((a, b) => a.startMs - b.startMs);
  const lines: SuiteMaterial["lines"] = [];
  let total = 0;
  let cut = false;
  for (const s of said) {
    const text = clip(s.text, L.lineChars);
    if (lines.length >= L.lines || total + text.length > L.totalChars) {
      cut = true;
      break;
    }
    if (text.length < s.text.length) cut = true;
    total += text.length;
    lines.push({ n: lines.length + 1, speaker: s.speaker, t: Math.min(1_000_000, Math.max(0, s.startMs) / 1000), text });
  }
  const zone = await tenantZone(tenantId);
  return {
    transcriptId: read.transcript.id,
    material: {
      ref: `call/${head.id}`,
      kind: "call",
      title: titleOf(head, zone),
      at: new Date(head.started_at).toISOString(),
      url: callUrl(base, head.id),
      summary: (read.analysis?.summary ?? []).filter((s) => typeof s === "string" && s.trim()).slice(0, L.summary).map((s) => clip(s.trim(), L.summaryChars)),
      speakers,
      lines,
      outside_words: false,
      cut,
    },
  };
}

/**
 * The whole exchange, the shared route's envelope (`answerSuiteMaterial`) around Cape's reader, find and read. 503
 * `not_configured` with no issuer; 401 `unauthorized` for a missing or refused token, or a reader it cannot resolve;
 * 400 `invalid_body` for a body it cannot read, or one naming something Cape does not have (read before the token, so
 * a bad body never spends it); otherwise the answer.
 */
export function serveSuiteRead(req: Request, verify: ReaderTokenVerifier | null = suiteReadVerifier()): Promise<Response> {
  // The transcript the material was read from, for the access log line below.
  let transcriptId: string | null = null;
  return answerSuiteMaterial(req, {
    app: APP,
    verify,
    reader: (claims) => readerOf(claims.app_user_id),
    find: async (viewer, request) => {
      const tenantId = await soleTenantId();
      return tenantId ? findCalls(viewer, tenantId, request, capeOrigin()) : [];
    },
    read: async (viewer, ref) => {
      const tenantId = await soleTenantId();
      const read = tenantId ? await readCall(viewer, tenantId, ref.id, capeOrigin()) : null;
      transcriptId = read?.transcriptId ?? null;
      return read?.material ?? null;
    },
    // Before the words leave, as call detail's view and transcript are logged: who read which call, through which product.
    beforeMaterial: async (viewer, material, claims) => {
      await logAccess(db, { userId: viewer.id, action: "call.suite_read", subject: material.ref.replace("/", ":"), req,
        detail: { app: claims.azp, transcriptId } });
    },
    onTokenRefused: (code) => console.warn(`[suite-read] token refused: ${code}`),
  });
}
