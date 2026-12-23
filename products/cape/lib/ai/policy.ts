import { and, eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { capVocabulary } from "@codefox/shared/ai/core.ts";
import { db, type DbOrTx, type Tx } from "@/lib/db/client";
import { aiNeverSend, aiPolicies } from "@/lib/db/schema/ai";
import { users } from "@/lib/db/schema/auth";
import type { Env } from "@/lib/config/env";
import { logAccess } from "@/lib/admin/access-log";
import { backupsRow } from "@/lib/provider/backups";
import { normaliseDialled } from "@/lib/outbound/number";
import { newId } from "@/lib/ids";
import type { AiGatewayView, AiPolicyPut, AiPolicyView, NeverSendRow } from "./api-types";
import { revalidateOpenAi } from "./facts";
import { adminUsageUrl, gatewayState, summaryRoute, transcriptionRoute, type GatewayState } from "./gateway";
import { gatewayWords, summaryReach, transcriptionReach } from "./reach";
import { recordingCapture } from "@/lib/recording/capture";
import { announceNeverSend } from "@/lib/suite-events/calls";

/**
 * The tenant's AI policy (plan 05 A1), Settings → Recording and AI. **No row is off**: nothing about a call leaves the server until an
 * admin switches transcription on. The policy is only what Cape does with calls — transcribe, redact, summarise. The
 * models, the vendor keys, the prices and the limits are Foxden Admin's (product owner: "everything is
 * done in Admin"): Cape asks its gateway by tier (`./gateway.ts`), and Settings → Recording and AI shows what Admin decided, read-only,
 * with a link to Admin → AI. While Admin isn't connected, AI is off (the suite's one AI rule, `./mode.ts`); Cape
 * keeps no prices or budget. A NEW install set up with Admin connected starts with a row that has transcription and
 * summaries on (`lib/auth/automatic.ts`); an install with no row reads off, as it always has.
 *
 * Switching on is refused unless (A5) recordings are backed up off the server or the provider keeps its own copies —
 * enabling AI must never make a lost disk lose more — and unless Foxden Admin can do the work with nothing there that
 * only an operator can fix (`RouteReach.blocking`). The gate is also continuous (review 7b): while it is red, every call
 * is judged `backups_not_safe` and nothing new is sent. Every save — and every never-send number added — judges the
 * tenant's waiting calls again (`./facts.ts`): each that may no longer go is excluded with its reason and its ownership
 * generation bumped, in the same transaction, so a job in backoff or in flight cannot send again or commit what it gets
 * back (`06` r2 [M3]). Turning redaction off needs an explicit confirmation: card and ID numbers are then stored as heard.
 *
 * The policy's writer takes an advisory lock the import's AI verdict shares (`lockAiPolicyShared`), so a verdict is
 * never made on a policy a save is about to replace.
 */
const lockKey = (tenantId: string) => sql`hashtextextended(${`cape/ai-policy/${tenantId}`}, 0)`;
export async function lockAiPolicy(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey(tenantId)})`);
}
export async function lockAiPolicyShared(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${lockKey(tenantId)})`);
}

export interface AiPolicy {
  transcribe: boolean; summarise: boolean; redact: boolean; languages: string[];
  /** 0084: words and names calls often hold, sent with each transcription so they are spelled as written. */
  vocabulary: string[];
}

/** The saved row, or null (off). */
export async function readAiPolicy(q: DbOrTx, tenantId: string): Promise<AiPolicy | null> {
  const [row] = await q.select().from(aiPolicies).where(eq(aiPolicies.tenantId, tenantId));
  return row ? { transcribe: row.transcribe, summarise: row.summarise, redact: row.redact, languages: row.languages, vocabulary: row.vocabulary } : null;
}

const OFF: AiPolicy = { transcribe: false, summarise: false, redact: true, languages: ["en"], vocabulary: [] };

type GateEnv = Pick<Env, "CAPE_PROVIDER_RECORDING_DELETE" | "BACKUP_RCLONE_REMOTE" | "CAPE_VOICE_DRIVER">;
/** A5's coupling, from the same row Settings → Provider shows. Both drivers delete their copies after import unless `off`
 * (Twilio since Twilio parity). */
export function aiGate(e: GateEnv): AiPolicyView["gate"] {
  const backups = backupsRow(e), deletion = e.CAPE_PROVIDER_RECORDING_DELETE !== "off" ? "on" : "off";
  const canEnable = backups.tone === "on" || deletion === "off";
  return { canEnable, backups: { tone: backups.tone, word: backups.word, why: backups.why }, providerDeletion: deletion,
    why: canEnable ? null : "AI can be switched on only while recordings are backed up off this server, or while the phone provider keeps its own copies (CAPE_PROVIDER_RECORDING_DELETE=off). A transcript is never a backup of a recording." };
}

type GatewayEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

function gatewayView(gw: GatewayState | null): AiGatewayView | null {
  if (!gw) return null;
  const usageUrl = adminUsageUrl(gw.origin);
  if (!gw.reached) return { origin: gw.origin, usageUrl, reached: false, problem: gatewayWords(gw)?.detail ?? null, limits: null, tiers: [] };
  const { limits, limit, tiers } = gw.status;
  return { origin: gw.origin, usageUrl, reached: true, problem: null, limits: { ...limits, refusal: limit.allowed ? null : gatewayWords(gw)?.detail ?? limit.code },
    tiers: tiers.map(t => ({ tier: t.tier, model: t.model, configured: t.configured })) };
}

export async function aiPolicyView(e: GateEnv & GatewayEnv, tenantId: string, q: DbOrTx = db, opts: { gateway?: GatewayState | null } = {}): Promise<AiPolicyView> {
  const saved = await readAiPolicy(q, tenantId);
  const gw = opts.gateway !== undefined ? opts.gateway : await gatewayState(e);
  const routed = gw?.reached ? summaryRoute(gw.status) : null;
  const heard = gw?.reached ? transcriptionRoute(gw.status) : null;
  return { policy: saved ?? OFF, saved: saved !== null,
    transcription: { model: heard?.model ?? null, via: gw ? "admin" : null, reach: transcriptionReach(e, gw) },
    summaries: { model: routed?.model ?? null, via: gw ? "admin" : null, reach: summaryReach(e, gw) },
    gateway: gatewayView(gw), gate: aiGate(e), recording: await recordingCapture(q, tenantId) };
}

export const aiPolicyPut = z.object({
  transcribe: z.boolean(),
  redact: z.boolean(),
  /** Stage 7c: summaries and the outcome hint, on the model Foxden Admin routes Cape's summaries to. Absent keeps what is saved. */
  summarise: z.boolean().optional(),
  /** Review 7b: switching redaction off stores card and ID numbers as heard — the admin must say so. */
  confirmRedactOff: z.boolean().optional(),
  /**
   * 0084: words to expect. Absent keeps what is saved. Kept as `capVocabulary` cuts it — trimmed, repeats and blanks
   * dropped, at most 40 of at most 40 characters — so what is shown after a save is exactly what is sent.
   */
  vocabulary: z.array(z.string().max(200)).max(200).optional(),
}).strict() satisfies z.ZodType<AiPolicyPut>;

export type AiPolicyPutResult = { status: "ok"; view: AiPolicyView }
  | { status: "refused"; code: "backups_not_safe" | "transcription_unavailable" | "redact_off_unconfirmed" | "summaries_unavailable"; detail?: string };

export async function putAiPolicy(actor: { userId: string; req: Request }, e: GateEnv & GatewayEnv, tenantId: string, body: AiPolicyPut,
  opts: { gateway?: GatewayState | null } = {}): Promise<AiPolicyPutResult> {
  // Asked before the transaction (a network call never holds the policy lock), and fresh: a save decides on what is true now.
  const gw = opts.gateway !== undefined ? opts.gateway : await gatewayState(e, { fresh: true });
  return db.transaction(async tx => {
    await lockAiPolicy(tx, tenantId);
    const before = await readAiPolicy(tx, tenantId), current = before ?? OFF;
    // Transcription switched on: Foxden Admin must be able to do it.
    if (body.transcribe && !current.transcribe) {
      if (!aiGate(e).canEnable) return { status: "refused", code: "backups_not_safe" } as const;
      const reach = transcriptionReach(e, gw);
      if (reach.blocking) return { status: "refused", code: "transcription_unavailable", detail: reach.detail } as const;
    }
    if (!body.redact && current.redact && body.confirmRedactOff !== true) return { status: "refused", code: "redact_off_unconfirmed" } as const;
    // Stage 7c: summaries switched on need a model Admin routes Cape's summaries to, with its key.
    const summarise = body.summarise ?? current.summarise;
    if (summarise && !current.summarise) {
      const reach = summaryReach(e, gw);
      if (reach.blocking) return { status: "refused", code: "summaries_unavailable", detail: reach.detail } as const;
    }
    const vocabulary = body.vocabulary ? capVocabulary(body.vocabulary) : current.vocabulary;
    const values = { transcribe: body.transcribe, redact: body.redact, summarise, vocabulary, updatedBy: actor.userId, updatedAt: new Date() };
    await tx.insert(aiPolicies).values({ tenantId, ...values }).onConflictDoUpdate({ target: aiPolicies.tenantId, set: values });
    const revoked = (await revalidateOpenAi(tx, tenantId, e)).length;
    // Summaries switched off: a call waiting on one keeps its transcript and is ready; a request in flight is discarded
    // (its generation is bumped, so its result cannot commit).
    if (!summarise) await tx.execute(sql`UPDATE call_ai SET state = 'ready', ownership_generation = ownership_generation + 1, updated_at = clock_timestamp()
      WHERE tenant_id = ${tenantId} AND state = 'analysing'`);
    await logAccess(tx, { userId: actor.userId, action: "admin.ai_policy.update", subject: `ai-policy:${tenantId}`, req: actor.req,
      detail: { before: before ? { transcribe: before.transcribe, redact: before.redact, summarise: before.summarise, vocabularyTerms: before.vocabulary.length } : null,
        after: { transcribe: body.transcribe, redact: body.redact, summarise, vocabularyTerms: vocabulary.length }, revoked } });
    return { status: "ok", view: await aiPolicyView(e, tenantId, tx, { gateway: gw }) } as const;
  });
}

// The never-send list: numbers whose calls are never transcribed (until M0.5's erasure/objection list exists).
export async function listNeverSend(tenantId: string): Promise<NeverSendRow[]> {
  const rows = await db.select({ id: aiNeverSend.id, e164: aiNeverSend.e164, reason: aiNeverSend.reason, createdAt: aiNeverSend.createdAt,
    name: users.name, email: users.email }).from(aiNeverSend).innerJoin(users, eq(users.id, aiNeverSend.addedBy))
    .where(eq(aiNeverSend.tenantId, tenantId)).orderBy(aiNeverSend.createdAt);
  return rows.map(r => ({ id: r.id, e164: r.e164, reason: r.reason, addedBy: r.name || r.email, createdAt: r.createdAt.toISOString() }));
}

export const neverSendPost = z.object({ e164: z.string().trim().min(1).max(40), reason: z.string().trim().max(200).optional() }).strict();

/** `home`: the tenant's home country (0100), where a number typed without its country code is read. */
export async function addNeverSend(actor: { userId: string; req: Request }, tenantId: string, body: z.infer<typeof neverSendPost>, home: string):
  Promise<{ status: "ok"; number: NeverSendRow } | { status: "invalid_number" } | { status: "exists" }> {
  const parsed = normaliseDialled(body.e164, home);
  if (!parsed.ok) return { status: "invalid_number" };
  return db.transaction(async tx => {
    // Review 7b C1: a number added here stops its calls still waiting for AI, in this transaction.
    await lockAiPolicy(tx, tenantId);
    const id = newId("ans");
    const inserted = await tx.insert(aiNeverSend).values({ id, tenantId, e164: parsed.e164, reason: body.reason || null, addedBy: actor.userId })
      .onConflictDoNothing().returning();
    if (!inserted.length) return { status: "exists" } as const;
    const revoked = (await revalidateOpenAi(tx, tenantId)).length;
    // H14: its calls already told to the suite are told deleted, so Library lets them go now.
    const told = await announceNeverSend(tx, tenantId, parsed.e164);
    await logAccess(tx, { userId: actor.userId, action: "admin.ai_never_send.add", subject: `ai-never-send:${id}`, req: actor.req, detail: { revoked, told } });
    const [who] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, actor.userId));
    return { status: "ok", number: { id, e164: parsed.e164, reason: inserted[0].reason, addedBy: who?.name || who?.email || "", createdAt: inserted[0].createdAt.toISOString() } } as const;
  });
}

export async function removeNeverSend(actor: { userId: string; req: Request }, tenantId: string, id: string): Promise<boolean> {
  return db.transaction(async tx => {
    const gone = await tx.delete(aiNeverSend).where(and(eq(aiNeverSend.id, id), eq(aiNeverSend.tenantId, tenantId))).returning({ id: aiNeverSend.id });
    if (!gone.length) return false;
    await logAccess(tx, { userId: actor.userId, action: "admin.ai_never_send.remove", subject: `ai-never-send:${id}`, req: actor.req });
    return true;
  });
}
