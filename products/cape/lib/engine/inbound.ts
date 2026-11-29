import { and, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { admissions, instructionTokens, interactions, legs, mediaSessions, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox } from "@/lib/db/schema/observations";
import { disposeInstructionReceipt } from "@/lib/inbox/persist";
import { newId } from "@/lib/ids";
import type { Attribution } from "@/lib/routing/attribution";
import { mintInstructionToken } from "@/lib/tokens/instruction";
import { DEFAULT_MAX_LEG_SECONDS } from "@/lib/driver/conference";
import { decide, type Decision } from "./decide";
import { numberRouting, planMenuAnswer, readCommittedMenuPlan, type MenuPlanned } from "./menu";
import { PROMPT_MAX_CHARS, promptBoundSeconds, sayBoundSeconds } from "./plan/voicemail";
import { spokenFor } from "@/lib/prompts/spoken";
import { chooseTreatment, DEFAULT_MAX_WAIT_SECONDS, openQueueVisit, planVoicemailAnswer, readCommittedVoicemailPlan, recordCallerNumber,
  type MaxWait, type VoicemailPlanned } from "./voicemail";
import type { EngineLease } from "./lease";
import { ACTION_DELIVERY_ALLOWANCE_SECONDS, buildInboundPlan, JOIN_ALLOWANCE_MS, openInboundPlan,
  RESPONSE_ALLOWANCE_MS, sealInboundPlan, type InboundDocumentPlan } from "./plan/inbound";
import { getDriver, renderer } from "@/lib/driver";
import { driverConfig } from "@/lib/driver/config";
import { recordingDecision } from "@/lib/recording/capture";
import { homeCountryOf } from "@/lib/admin/calling";
import { sayLanguageFor } from "@/lib/prompts/say-language";

export interface InboundContext {
  inboxId: bigint; accountSid: string; callSid: string;
  attribution: Extract<Attribution, { state: "attributed" }>;
  baseUrl: string; region?: string | null; maxLegSeconds?: number;
  /** The caller's `From`, kept for the worklist (withheld when not E.164). */
  from?: string | null;
  /** MW-1's max wait: absent = the queue's setting (0014); set only by the test-only knob. */
  maxWait?: MaxWait;
}
export type InboundResult =
  | { status: "planned"; tokenId: string; commandId: string; plan: InboundDocumentPlan }
  | VoicemailPlanned
  | MenuPlanned
  | { status: "refused"; reason: "inbound_replay_unproven"; existingCommandId: string | null };

export async function readCommittedPlan(tokenId: string, secret: string): Promise<InboundDocumentPlan> {
  const [row] = await db.select().from(instructionTokens).where(eq(instructionTokens.id, tokenId));
  if (!row) throw new Error("committed_plan_missing");
  const plan = openInboundPlan(row.plan.document, secret);
  if (plan.planRevision !== row.planRevision || plan.interactionId !== row.interactionId ||
      plan.mediaSessionId !== row.mediaSessionId || plan.routingGeneration !== row.routingGeneration) throw new Error("committed_plan_mismatch");
  return plan;
}

/** 9N / OB-8: only the leased engine decides. The route receives committed data. */
export async function planInboundCall(owner: EngineLease, ctx: InboundContext, secret: string): Promise<InboundResult> {
  const committed = await decide(owner, async d => {
    const { tx } = d;
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, ctx.inboxId)).for("update");
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:incoming") throw new Error("verified_instruction_receipt_required");
    const [existing] = await tx.select({ legId: adapterBindings.ourId, interactionId: legs.interactionId, tenantId: interactions.tenantId, clientId: interactions.clientId })
      .from(adapterBindings).innerJoin(legs, eq(legs.id, adapterBindings.ourId)).innerJoin(interactions, eq(interactions.id, legs.interactionId))
      .where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, ctx.accountSid),
        eq(adapterBindings.providerId, ctx.callSid), eq(adapterBindings.ourKind, "leg")));
    if (existing) {
      const [command] = await tx.select({ id: commands.id }).from(commands)
        .where(and(eq(commands.interactionId, existing.interactionId), eq(commands.effectClass, "generative-guarded"))).limit(1);
      await disposeInstructionReceipt(tx, ctx.inboxId, { state: "refused", reason: "inbound_replay_unproven", ...existing });
      await d.event("inbound.replay_refused", { legId: existing.legId, commandId: command?.id ?? null }, { interactionId: existing.interactionId, tenantId: existing.tenantId, clientId: existing.clientId });
      return { status: "refused", reason: "inbound_replay_unproven", existingCommandId: command?.id ?? null } as const;
    }
    if (receipt.state !== "pending") throw new Error("instruction_receipt_already_disposed");
    // `00` §2.4 / CH-1 / MW-2: closed hours and nobody logged in are decided
    // here, by the leased engine, before anything is minted for the queue.
    const treatment = await chooseTreatment(tx, ctx.attribution.tenantId);
    if (treatment.kind === "voicemail") return planVoicemailAnswer(d, ctx, treatment);
    const { attribution } = ctx;
    // 0013: the number's template decides what happens before the queue.
    const routing = await numberRouting(d, attribution.numberId, { tenantId: attribution.tenantId, clientId: attribution.clientId });
    // Review E0 B3: a driver that cannot spell the menu yet (Telnyx, slice 4) answers
    // a menu-routed number with the no-agents voicemail, as before it could queue.
    if (routing.template === "menu" && !getDriver().answersMenus)
      return planVoicemailAnswer(d, ctx, { kind: "voicemail", reason: "no-agents", staffed: treatment.staffed, calendar: treatment.calendar });
    const interactionId = newId("int"), legId = newId("leg");
    const scope = { tenantId: attribution.tenantId, clientId: attribution.clientId, interactionId };
    await tx.insert(interactions).values({ id: interactionId, tenantId: scope.tenantId, clientId: scope.clientId, direction: "inbound", routingGeneration: 1,
      numberId: attribution.numberId });
    // ID-3: unsolicited inbound has no attempt. Provider identity stays in bindings.
    await tx.insert(legs).values({ id: legId, interactionId, tenantId: attribution.tenantId, role: "customer", state: "ringing" });
    await tx.insert(adapterBindings).values({ id: newId("bnd"), driver: driverConfig().id, ourId: legId, ourKind: "leg",
      providerId: ctx.callSid, providerScope: ctx.accountSid });
    for (const r of [{ resourceId: interactionId, kind: "interaction" }, { resourceId: legId, kind: "leg" }])
      await tx.insert(resources).values({ id: r.resourceId, kind: r.kind, conflictClass: "ordinary" });
    await recordCallerNumber(tx, interactionId, ctx.from);
    if (routing.template === "menu") return planMenuAnswer(d, ctx, scope, legId, routing, treatment);
    // 0078: the welcome slot's library prompt (its audio when stored), else the template's own open message. 0094: only
    // with the number's caller intro on.
    const welcome = routing.template === "open-closed" && await callerIntroOn(tx, attribution.numberId)
      ? await spokenFor(tx, attribution.numberId, "welcome", routing.openMessage, ctx.baseUrl) : null;
    const welcomeText = welcome?.text.slice(0, PROMPT_MAX_CHARS);
    const prejoin = welcome && welcomeText
      ? [{ kind: "say" as const, text: welcomeText, seconds: promptBoundSeconds(welcomeText, welcome.audio), ...(welcome.audio ? { audio: welcome.audio } : {}) }] : [];
    // REV-1: fresh creation observes revision 0 in THIS transaction, not an invented prior read.
    const join = await commitQueueJoin(d, { scope, legId, observed: { interaction: 0, leg: 0 }, baseUrl: ctx.baseUrl, region: ctx.region,
      maxLegSeconds: ctx.maxLegSeconds, secret, maxWait: ctx.maxWait, prejoin, numberId: attribution.numberId });
    // numberId: which of the tenant's numbers was dialled — the offer card's
    // brand and greeting line (00 §5) are data on the number.
    await d.event("inbound.plan_committed", { numberId: attribution.numberId, treatment: "queue", template: routing.template, recordingNotice: join.recordingNotice, staffed: treatment.staffed, calendar: treatment.calendar, tokenId: join.tokenId, commandId: join.commandId, operationId: join.operationId, planRevision: 1,
      prejoinBoundSeconds: join.prejoinBoundSeconds, deadlineAnchor: join.anchor.toISOString(), deadlineAnchorKind: "pre-commit-db-sample",
      responseAllowanceMs: RESPONSE_ALLOWANCE_MS, joinAllowanceMs: JOIN_ALLOWANCE_MS }, { ...scope, routingGeneration: 1 });
    await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "inbound_initialized", interactionId, legId, operationId: join.operationId });
    return { status: "planned", tokenId: join.tokenId, commandId: join.commandId } as const;
  });
  if (committed.status === "refused") return committed;
  if (committed.status === "voicemail") return { ...committed, plan: await readCommittedVoicemailPlan(committed.commandId) };
  if (committed.status === "menu") return { ...committed, plan: await readCommittedMenuPlan(committed.commandId) };
  // A new read after COMMIT; no ctx/configuration is consulted by rendering.
  return { ...committed, plan: await readCommittedPlan(committed.tokenId, secret) };
}

/** 0094: the number's caller intro (its welcome and hold music). No number: off. */
async function callerIntroOn(tx: Tx, numberId: string | null): Promise<boolean> {
  if (!numberId) return false;
  const [n] = await tx.select({ on: numbers.callerIntro }).from(numbers).where(eq(numbers.id, numberId));
  return n?.on ?? false;
}

/**
 * The queue join (OB-8/9N), shared by the inbound decision and the menu's
 * choice: the room, the customer's pre-admission, the sealed document with its
 * single-use action token, ONE `member.join` command and the queue visit, all
 * in the caller's decision. `observed` is what that decision read of the
 * interaction and customer leg — 0 for ones it has just created.
 *
 * 0079: while this call will be recorded (`recordingDecision`: the policy, the dialled number `numberId`, the
 * instance's proven profile), the recording notice is the last thing the caller hears before the join — one bounded
 * `<Say>` after the template's own prejoin, unless the admin switched it off. `recordingNotice` (the words, or null) goes
 * on the caller's committing event, and the recording is planned only for a caller it was spoken to.
 */
export async function commitQueueJoin(d: Decision, args: { scope: { tenantId: string; clientId: string; interactionId: string }; legId: string;
  observed: { interaction: number; leg: number; interactionBarrier?: number; legBarrier?: number }; baseUrl: string; region?: string | null;
  maxLegSeconds?: number; secret: string; maxWait?: MaxWait; prejoin?: unknown[]; queueId?: string; numberId: string | null }) {
  const { tx } = d;
  const { scope, legId } = args;
  const recording = await recordingDecision(tx, scope.tenantId, args.numberId, "inbound-main-customer");
  // 0094: with the number's caller intro off, the caller waits to the ringback instead of the provider's hold music.
  const waitAudio = await callerIntroOn(tx, args.numberId) ? undefined : "ringback" as const;
  const recordingNotice = recording.records ? recording.notice : null;
  // The welcome and the notice are read in the English of the tenant's home country (none for South Africa).
  const language = sayLanguageFor(await homeCountryOf(tx, scope.tenantId));
  const prejoin = recordingNotice ? [...(args.prejoin ?? []), { kind: "say" as const, text: recordingNotice, seconds: sayBoundSeconds(recordingNotice) }] : args.prejoin;
  const interactionId = scope.interactionId;
  const mediaSessionId = newId("med"), admissionId = newId("adm"), operationId = newId("opr"), commandId = newId("cmd");
  const routingGeneration = 1, planRevision = 1;
  const maxLegSeconds = args.maxLegSeconds ?? DEFAULT_MAX_LEG_SECONDS;
  await tx.insert(mediaSessions).values({ id: mediaSessionId, interactionId, kind: "main-customer" });
  await tx.insert(resources).values({ id: mediaSessionId, kind: "media_session", conflictClass: "ordinary" });
  // Each resource is bumped once for all its intents.
  const expectations = await d.revise([
    { resourceId: interactionId, kind: "interaction", observedRevision: args.observed.interaction, barrierSeq: args.observed.interactionBarrier ?? 0 },
    { resourceId: mediaSessionId, kind: "media_session", observedRevision: 0, barrierSeq: 0 },
    { resourceId: legId, kind: "leg", observedRevision: args.observed.leg, barrierSeq: args.observed.legBarrier ?? 0 }]);
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "admit-customer-leg",
    effectObservation: "member.joined", state: "planned", effectDeadline: new Date(0) });
  await tx.insert(admissions).values({ id: admissionId, mediaSessionId, interactionId, legId, operationId,
    routingGeneration, role: "customer", state: "admitted", muteUntilAdmitted: "no", decidedAt: sql`clock_timestamp()` });
  let plan!: InboundDocumentPlan;
  const credential = await mintInstructionToken({ interactionId, mediaSessionId, legId, admissionId, routingGeneration,
    purpose: "inbound", planRevision, plan: { kind: "inbound-dial-action", mediaSessionId, operationId, commandId },
    ttlSeconds: maxLegSeconds + ACTION_DELIVERY_ALLOWANCE_SECONDS + RESPONSE_ALLOWANCE_MS / 1000,
    documentPlan: ({ token }) => {
      plan = buildInboundPlan({ interactionId, mediaSessionId, legId, admissionId, operationId, commandId,
        routingGeneration, planRevision, baseUrl: args.baseUrl, region: args.region, maxLegSeconds, actionToken: token, prejoin, waitAudio, language });
      renderer().inbound(plan); // OB-8: an unrenderable plan fails inside the decision, before commit
      return sealInboundPlan(plan, args.secret);
    },
  }, tx);
  // PostgreSQL cannot tell this transaction its future COMMIT timestamp.
  // This is explicitly a PRE-commit sample, not a fictitious commit instant.
  // Commit + handoff must fit responseAllowance; the executor refuses if it
  // cannot. Thus every emitted document retains the full prefix+join budget.
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const anchor = new Date(clock.at);
  const deadline = new Date(anchor.getTime() + RESPONSE_ALLOWANCE_MS);
  await tx.update(operations).set({ effectDeadline: new Date(deadline.getTime() + plan.prejoinBoundSeconds * 1000 + JOIN_ALLOWANCE_MS) })
    .where(eq(operations.id, operationId));
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: interactionId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
    fenceClass: "strict-revision", leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(),
    routingGeneration, agentSessionGeneration: null, campaignEpoch: null, claimId: null, reservationRefs: [],
    attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [], deadline,
    desiredEffect: { kind: "member.join", legId, mediaSessionId, admissionId, tokenId: credential.id, planRevision },
    effectClass: "generative-guarded", conflictClass: "ordinary", priority: "normal", capabilityRefs: [], state: "pending" });
  // MW-1: the visit's max-wait clock starts at the same pre-commit sample.
  await openQueueVisit(d, scope, anchor, args.maxWait ?? { seconds: DEFAULT_MAX_WAIT_SECONDS, source: "default" }, { queueId: args.queueId });
  return { tokenId: credential.id, commandId, operationId, anchor, prejoinBoundSeconds: plan.prejoinBoundSeconds, recordingNotice };
}
