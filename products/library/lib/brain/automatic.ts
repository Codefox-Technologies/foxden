/**
 * What a NEW organisation starts with, so that it acts and connects by itself (product owner: "I want the
 * default to be automatic across the suite so that everything feels seamlessly connected").
 * Each is a choice the organisation's managers can switch off again where it
 * was always made (Settings, Brain; Settings, Connections; Settings, Space types), and each screen there says who then
 * reads what, as it did when a person had to make the choice.
 *
 * - **Only for an organisation made now.** `seedAutomaticDefaults` runs once, from `seedFreshOrganisation`
 *   (lib/templates/starters.ts), in the transaction that makes the organisation and its first person. Each choice is
 *   written as the organisation's own row, exactly as a manager's save would leave it. Nothing here is a reader's
 *   default: `LISTEN_DEFAULTS`, `PAGE_DEFAULTS`, `momentOptions`, `SUITE_LINKS_DEFAULT_ON` and a type's unset
 *   `link_mentions` read as they always did, so an organisation that exists, and an upgrade, keep every setting they
 *   have. No migration writes any of this.
 * - **What it chooses**, and who then reads what:
 *   - Call notes take every call matched to a company (`calls: "matched"`), not only calls shared with the whole
 *     organisation in Arctic: the notes of a call some people could not open in Arctic are read by every reader of
 *     that company's space. A company with no space is given one (`makeSpaces`), read by everyone the type's new
 *     spaces let in. Calls with no company go to the organisation's own space (`unmatchedSpaceId`, as before).
 *   - Overview pages show the deal's stage (`showStage`): every reader of the space reads it, including people Fennec
 *     would not show the deal to.
 *   - Every moment is on (`MOMENT_IDS`): a signed copy, a won deal and the day it was won, and a phone call's notes
 *     are read by every reader of the space each is filed in. A moment whose product is not linked does nothing.
 *   - Links in pages are on for Fennec, Arctic and Corsac. This one lets nobody read more: each reader sees a record
 *     only when the other product says they may.
 *   - An AI's save links the known pages it names (`link_mentions: "on"`) in every type the organisation starts with.
 *     It changes only the text of that save, in the same version, so undoing the save undoes it.
 * - **Audited as the system's** (no actor, `firstSetup: true`), as naming the space for calls with no client always was.
 * - **The other products are told as a manager's save tells them**: Arctic which calls to send, Admin which events to
 *   deliver, each by its job, which does nothing while that product is not connected and is asked again by the hourly
 *   sweep once it is (./listen/arctic.ts `sweepArcticCalls`, ./moments/subscribe.ts `sweepSubscription`).
 */
import { SUITE_GRAPH_APPS } from "@codefox/shared/contracts/suite-graph.ts";
import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { audit, brainMomentOn, brainSettings, organisations, spaceTypes, suiteSettings, type BrainCapability } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { ARCTIC_CALLS_JOB } from "./listen/arctic";
import { MOMENT_IDS } from "./moments/registry";
import { SUBSCRIBE_JOB } from "./moments/subscribe";
import type { ListenOptions, PageOptions } from "./settings";

/** Call notes on a new organisation, beside the space for calls with no company. */
export const AUTOMATIC_LISTEN: Pick<ListenOptions, "calls" | "makeSpaces"> = { calls: "matched", makeSpaces: true };
/** Overview pages on a new organisation. */
export const AUTOMATIC_PAGE: Pick<PageOptions, "showStage"> = { showStage: true };
/** A new organisation's types link the known pages an AI's save names. */
export const AUTOMATIC_LINK_MENTIONS = "on" as const;

/**
 * The choices above, written for an organisation made in this transaction. `companySpaceId` is its own space, named
 * for calls with no company. A part is on or off as the organisation's default has it (`brain_on_by_default`, true
 * for every organisation made since 0064), so only its options are chosen here.
 */
export async function seedAutomaticDefaults(tx: Tx, organisationId: string, companySpaceId: string, now = new Date()): Promise<void> {
  const [org] = await tx.select({ on: organisations.brainOnByDefault }).from(organisations).where(eq(organisations.id, organisationId));
  const on = org?.on === true;
  const parts: Array<[BrainCapability, Record<string, unknown>]> = [
    ["listen", { unmatchedSpaceId: companySpaceId, ...AUTOMATIC_LISTEN }],
    ["page", { ...AUTOMATIC_PAGE }],
    ["moments", Object.fromEntries(MOMENT_IDS.map((m) => [m, true]))],
  ];
  const made = new Set<BrainCapability>();
  for (const [capability, options] of parts) {
    const rows = await tx.insert(brainSettings).values({ organisationId, capability, enabled: on, options }).onConflictDoNothing().returning({ capability: brainSettings.capability });
    if (!rows.length) continue;
    made.add(capability);
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "brain.switch", subjectKind: "organisation", subjectId: organisationId, detail: { capability, on, cap: null, options: Object.keys(options), firstSetup: true } });
  }
  // As a manager's save does (./settings.ts `setOrgBrain`): Arctic is told which calls to send, each moment acts on
  // what happens from now, and Admin is told which events to deliver.
  if (made.has("listen")) await enqueueDelivery(tx, ARCTIC_CALLS_JOB, { organisationId }, { idempotencyKey: `${ARCTIC_CALLS_JOB}:${organisationId}:${now.toISOString()}` });
  if (made.has("moments")) {
    if (on) for (const m of MOMENT_IDS) await tx.insert(brainMomentOn).values({ organisationId, moment: m, onSince: now }).onConflictDoNothing();
    await enqueueDelivery(tx, SUBSCRIBE_JOB, {}, { idempotencyKey: `${SUBSCRIBE_JOB}:${now.toISOString()}` });
  }

  for (const app of SUITE_GRAPH_APPS) {
    const rows = await tx.insert(suiteSettings).values({ organisationId, app, linksOn: true }).onConflictDoNothing().returning({ app: suiteSettings.app });
    if (rows.length) await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "suite.links", subjectKind: "organisation", subjectId: organisationId, detail: { app, to: true, firstSetup: true } });
  }

  const types = await tx
    .update(spaceTypes)
    .set({ linkMentions: AUTOMATIC_LINK_MENTIONS })
    .where(and(eq(spaceTypes.organisationId, organisationId), isNull(spaceTypes.linkMentions)))
    .returning({ id: spaceTypes.id, key: spaceTypes.key });
  for (const t of types) {
    await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: "space_type.update", subjectKind: "space_type", subjectId: t.id, detail: { key: t.key, linkMentions: AUTOMATIC_LINK_MENTIONS, firstSetup: true } });
  }
}
