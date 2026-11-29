import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { interactions, legs, resources } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { numbers } from "@/lib/db/schema/scope";
import { acceptOnEvidence, evidenceEntry } from "@/lib/executor/evidence";
import { disposeInstructionReceipt } from "@/lib/inbox/persist";
import { newId } from "@/lib/ids";
import { decide, type Decision } from "./decide";
import { commitQueueJoin, readCommittedPlan, type InboundContext } from "./inbound";
import type { EngineLease } from "./lease";
import { buildMenuPlan, parseMenuPlan, parseNumberRouting, routeChoice, type MenuDocumentPlan, type NumberRouting } from "./plan/menu";
import { RESPONSE_ALLOWANCE_MS, type InboundDocumentPlan } from "./plan/inbound";
import type { VoicemailDocumentPlan } from "./plan/voicemail";
import { queueOfClient } from "./queues";
import { chooseTreatment, commitVoicemailAnswer, readCommittedVoicemailPlan, rejectEmptyVisit, voicemailProfile, type MaxWait, type Treatment } from "./voicemail";
import { renderer } from "@/lib/driver";
import { spokenFor } from "@/lib/prompts/spoken";
import { driverConfig } from "@/lib/driver/config";
import { homeCountryOf } from "@/lib/admin/calling";
import { sayLanguageFor } from "@/lib/prompts/say-language";

/**
 * The `menu` template (0013), in two leased decisions:
 *
 *  1. **the incoming call** — closed hours and nobody logged in still decide
 *     first (CH-1, MW-2); otherwise the interaction and customer leg are
 *     created with ONE `menu.answer` command whose plan is the enumerated
 *     `<Gather>` document. The route renders only that plan;
 *  2. **the choice** — Twilio posts the Gather's action to `/api/voice/menu`.
 *     That request is the menu's effect evidence (the command is accepted on
 *     it). The digit picks the option; no input and an invalid digit go to the
 *     queue. A queue choice re-checks the line (it may have closed, or the
 *     last agent left, while the prompt played) and commits the same queue
 *     join the straight path does; a voicemail choice commits the voicemail
 *     answer. Either document is rendered in-band as the response. A second
 *     menu request for the same call is refused (OBS-24), never answered twice.
 */
export type MenuPlanned = { status: "menu"; commandId: string; plan: MenuDocumentPlan };
type Scope = { tenantId: string; clientId: string; interactionId: string };
const STRAIGHT: NumberRouting = { template: "straight-to-queue" };

/** The number's template; invalid settings send the caller straight to the queue and say so. */
export async function numberRouting(d: Decision, numberId: string | null, scope: { tenantId: string; clientId: string }): Promise<NumberRouting> {
  if (!numberId) return STRAIGHT;
  const [n] = await d.tx.select({ template: numbers.menuTemplate, settings: numbers.menuSettings }).from(numbers).where(eq(numbers.id, numberId));
  if (!n) return STRAIGHT;
  const routing = parseNumberRouting(n.template, n.settings);
  if (routing) return routing;
  await d.event("menu.settings_invalid", { numberId, template: n.template, fallback: "straight-to-queue" }, scope);
  return STRAIGHT;
}

export async function planMenuAnswer(d: Decision, ctx: InboundContext, scope: Scope, legId: string,
  routing: Extract<NumberRouting, { template: "menu" }>, treatment: Extract<Treatment, { kind: "queue" }>): Promise<{ status: "menu"; commandId: string }> {
  const { tx } = d;
  const operationId = newId("opr"), commandId = newId("cmd");
  const expectations = await d.revise([{ resourceId: scope.interactionId, kind: "interaction", observedRevision: 0, barrierSeq: 0 },
    { resourceId: legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
  // 0078: the menu slot's library prompt (its audio when stored), else the settings' own words.
  const spoken = await spokenFor(tx, ctx.attribution.numberId, "menu", routing.prompt, ctx.baseUrl);
  const language = sayLanguageFor(await homeCountryOf(tx, scope.tenantId));
  const plan = buildMenuPlan({ interactionId: scope.interactionId, legId, operationId, commandId, planRevision: 1, baseUrl: ctx.baseUrl, routing, spoken, language });
  renderer().menu(plan); // OB-8: fail inside the decision, before commit
  const [clock] = await tx.execute<{ at: Date }>(sql`SELECT clock_timestamp() AS at`);
  const anchor = new Date(clock.at), deadline = new Date(anchor.getTime() + RESPONSE_ALLOWANCE_MS);
  // The effect is the Gather's action arriving (with or without a digit). A
  // caller who hangs up during the prompt leaves none; the deadline says so.
  await tx.insert(operations).values({ id: operationId, ...scope, kind: "answer-menu", effectObservation: "menu.request",
    state: "planned", effectDeadline: new Date(deadline.getTime() + (plan.boundSeconds + 30) * 1000) });
  await tx.insert(commands).values({ id: commandId, operationId, ...scope, resourceId: scope.interactionId,
    affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
    fenceClass: "strict-revision", leaderEpoch: d.leaderEpoch, decisionSeq: d.seq, decisionOrdinal: d.ordinal(),
    routingGeneration: 1, agentSessionGeneration: null, campaignEpoch: null, claimId: null, reservationRefs: [],
    attemptId: null, deadlineTokenId: null, policyRef: null, dependsOn: [], deadline,
    desiredEffect: { kind: "menu.answer", legId, planRevision: 1, plan },
    // A prompt heard is not undone: handed over once, never repeated.
    effectClass: "irreversible-external", conflictClass: "ordinary", priority: "normal", capabilityRefs: [], state: "pending" });
  await d.event("inbound.plan_committed", { numberId: ctx.attribution.numberId, treatment: "menu", template: "menu", staffed: treatment.staffed,
    calendar: treatment.calendar, commandId, operationId, planRevision: 1, options: plan.options, boundSeconds: plan.boundSeconds,
    deadlineAnchor: anchor.toISOString(), deadlineAnchorKind: "pre-commit-db-sample", responseAllowanceMs: RESPONSE_ALLOWANCE_MS }, { ...scope, routingGeneration: 1 });
  await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "inbound_menu_initialized", interactionId: scope.interactionId, legId, operationId });
  return { status: "menu", commandId };
}

export async function readCommittedMenuPlan(commandId: string): Promise<MenuDocumentPlan> {
  const [command] = await db.select().from(commands).where(eq(commands.id, commandId));
  if (!command || command.desiredEffect.kind !== "menu.answer") throw new Error("committed_plan_missing");
  const plan = parseMenuPlan(command.desiredEffect.plan);
  if (plan.commandId !== command.id || plan.interactionId !== command.interactionId) throw new Error("committed_plan_mismatch");
  return plan;
}

export interface MenuChoiceContext {
  inboxId: bigint; accountSid: string; callSid: string;
  /** Twilio's `Digits`: absent or empty on no input. */
  digits: string | null;
  baseUrl: string; region?: string | null; maxLegSeconds?: number; maxWait?: MaxWait;
}
export type MenuRefusal = "menu_call_unknown" | "menu_replay_unproven" | "call_ended";
export type MenuChoiceResult =
  | { status: "planned"; tokenId: string; commandId: string; plan: InboundDocumentPlan }
  | { status: "voicemail"; commandId: string; plan: VoicemailDocumentPlan }
  | { status: "refused"; reason: MenuRefusal };

export async function planMenuChoice(owner: EngineLease, ctx: MenuChoiceContext, secret: string): Promise<MenuChoiceResult> {
  const committed = await decide(owner, async d => {
    const { tx } = d;
    const [receipt] = await tx.select().from(observationInbox).where(eq(observationInbox.id, ctx.inboxId)).for("update");
    if (!receipt || receipt.signatureVerified !== "yes" || receipt.eventType !== "instruction-request:menu") throw new Error("verified_instruction_receipt_required");
    if (receipt.state !== "pending") throw new Error("instruction_receipt_already_disposed");
    const [bound] = await tx.select({ leg: legs }).from(adapterBindings).innerJoin(legs, eq(legs.id, adapterBindings.ourId))
      .where(and(eq(adapterBindings.driver, driverConfig().id), eq(adapterBindings.providerScope, ctx.accountSid), eq(adapterBindings.providerId, ctx.callSid),
        eq(adapterBindings.ourKind, "leg")));
    const [interaction] = bound ? await tx.select().from(interactions).where(eq(interactions.id, bound.leg.interactionId)).for("update") : [];
    const [menu] = interaction ? await tx.select().from(commands).where(and(eq(commands.interactionId, interaction.id),
      sql`${commands.desiredEffect}->>'kind' = 'menu.answer'`)).for("update") : [];
    const refuse = async (reason: MenuRefusal) => {
      await tx.update(observationInbox).set({ state: "refused", appliedAt: null }).where(eq(observationInbox.id, ctx.inboxId));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "refused", reason } })}::jsonb` })
        .where(eq(rawPayloads.id, receipt.rawPayloadRef));
      await d.event("menu.request_refused", { reason }, interaction ? { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id } : {});
      return { status: "refused", reason } as const;
    };
    if (!bound || bound.leg.role !== "customer" || !interaction || !menu) return refuse("menu_call_unknown");
    const chosen = await tx.execute(sql`SELECT 1 FROM call_events WHERE interaction_id = ${interaction.id} AND type = 'menu.chosen' LIMIT 1`);
    if (chosen.length) return refuse("menu_replay_unproven");
    if (interaction.state !== "live" || bound.leg.state === "ended") return refuse("call_ended");
    const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
    // The Gather's action arriving IS the menu's effect: the prompt ran.
    await tx.update(operations).set({ state: "effected", settledAt: sql`clock_timestamp()` })
      .where(and(eq(operations.id, menu.operationId), inArray(operations.state, ["planned", "in_flight"])));
    await acceptOnEvidence(tx, menu.id, evidenceEntry("provider-instruction-request", "menu-action", "received", "effect-observed"));
    await d.event("operation.effected", { operationId: menu.operationId, commandId: menu.id, evidence: "menu.request" }, scope);
    const plan = parseMenuPlan(menu.desiredEffect.plan);
    const choice = routeChoice(plan, ctx.digits);
    await d.event("menu.chosen", { result: choice.result, digit: choice.digit, target: choice.target }, scope);
    const rows = await tx.select().from(resources).where(inArray(resources.id, [interaction.id, bound.leg.id]));
    const r = (id: string) => rows.find(x => x.id === id)!;
    const observed = { interaction: r(interaction.id).currentRevision, interactionBarrier: r(interaction.id).barrierSeq,
      leg: r(bound.leg.id).currentRevision, legBarrier: r(bound.leg.id).barrierSeq };
    const [first] = await tx.execute<{ number_id: string | null }>(sql`SELECT payload->>'numberId' AS number_id FROM call_events
      WHERE interaction_id = ${interaction.id} AND type = 'inbound.plan_committed' ORDER BY log_position LIMIT 1`);
    let voicemail: "menu" | "closed-hours" | "no-agents" | null = choice.target.kind === "voicemail" ? "menu" : null;
    let treatment: Treatment | null = null;
    if (!voicemail) {
      // The line may have closed, or the last agent left, while the prompt played.
      treatment = await chooseTreatment(tx, interaction.tenantId);
      if (treatment.kind === "voicemail") voicemail = treatment.reason;
    }
    const wanted = choice.target.kind === "queue" && choice.target.queueId ? await queueOfClient(tx, choice.target.queueId, interaction.clientId) : null;
    if (voicemail) {
      const vm = await commitVoicemailAnswer(d, scope, bound.leg.id, observed, voicemail, first?.number_id ?? null, ctx.baseUrl);
      await d.event("menu.routed", { treatment: "voicemail", treatmentReason: voicemail, commandId: vm.commandId, operationId: vm.operationId,
        deadlineAnchor: vm.anchor.toISOString(), deadlineAnchorKind: "pre-commit-db-sample" }, scope);
      await d.event("voicemail.planned", { recordingId: vm.recordingId, segmentId: vm.segmentId, profileId: voicemailProfile(), commandId: vm.commandId,
        reason: voicemail, channelMap: { "1": "customer" }, boundSeconds: vm.plan.boundSeconds }, scope);
      // MW-2: the caller asked for a queue nobody staffs — a visit to that queue, refused (plan 02 P0).
      if (voicemail === "no-agents") await rejectEmptyVisit(d, scope, vm.anchor, wanted?.id);
      await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "menu_voicemail", interactionId: interaction.id, legId: bound.leg.id, operationId: vm.operationId });
      return { status: "voicemail", commandId: vm.commandId } as const;
    }
    const join = await commitQueueJoin(d, { scope, legId: bound.leg.id, observed, baseUrl: ctx.baseUrl, region: ctx.region,
      maxLegSeconds: ctx.maxLegSeconds, secret, maxWait: ctx.maxWait, queueId: wanted?.id, numberId: first?.number_id ?? null });
    await d.event("menu.routed", { treatment: "queue", recordingNotice: join.recordingNotice, staffed: true, calendar: treatment?.calendar ?? null, tokenId: join.tokenId, commandId: join.commandId,
      operationId: join.operationId, deadlineAnchor: join.anchor.toISOString(), deadlineAnchorKind: "pre-commit-db-sample" }, { ...scope, routingGeneration: 1 });
    await disposeInstructionReceipt(tx, ctx.inboxId, { state: "applied", reason: "menu_queue", interactionId: interaction.id, legId: bound.leg.id, operationId: join.operationId });
    return { status: "planned", tokenId: join.tokenId, commandId: join.commandId } as const;
  });
  if (committed.status === "refused") return committed;
  if (committed.status === "voicemail") return { ...committed, plan: await readCommittedVoicemailPlan(committed.commandId) };
  return { ...committed, plan: await readCommittedPlan(committed.tokenId, secret) };
}
