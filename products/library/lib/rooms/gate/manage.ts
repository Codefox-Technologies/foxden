/**
 * A room's gate as its owner sets it (design §11.4): adding a step of a kind, configuring
 * it, ordering it, removing it, publishing a newer version of a step's terms, and deciding who an approval
 * step lets in, and when each item opens (`setItemOpens`, 0044). Everything here is the room's own setting
 * (its owner's and its space managers'), checked by the step's kind; nothing is Library's own process. Every
 * change is audited.
 *
 * Each gated item opens after a step of its own (0044; NULL is every live step), so the gate's changes keep
 * every item opening when it did:
 *
 * - **Adding a step** first pins the items still on every step to the step that was last, so a new step
 *   asks only of the items that are set to need it.
 * - **Removing a step** re-pins its items to the next live step after it (or to every step left, when it
 *   was the last): an item never opens earlier than its owner set it to, short of the step it named.
 */
import { and, asc, eq, isNull, max, notInArray, or } from "drizzle-orm";
import { email as mailConfig, fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { gateApprovals, gateSteps, invitees, roomEvents, roomItems, roomPresets, versions, type ApprovalDecision, type OpensFor } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { LOOKUP_WORDS, readDeal } from "@/lib/integrations/fennec/lookup";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { insertPage } from "@/lib/pages/write";
import { checkCut, managedItem } from "@/lib/rooms/items";
import { recordRoom, requireRoomManager, roomFor, RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import { NotFoundError, type Viewer } from "@/lib/spaces/access";
import { insertVersion } from "@/lib/write/versions";
import { liveSteps } from "./engine";
import { APPROVAL_KIND, NDA_KINDS, type OpensChoice } from "./opens";
import { kindOf, STEPS, type AnyKind } from "./steps";
import type { AcceptTermsConfig } from "./steps/accept-terms";
import type { OwnerApprovalConfig } from "./steps/owner-approval";
import type { FormValues, StepRow } from "./steps/step";
import { STARTER_TERMS, STARTER_TERMS_TITLE } from "./words";

/** Most steps one gate holds: a gate is a few steps, not a process engine. */
export const MAX_STEPS = 12;

const OPENS_FOR: readonly OpensFor[] = ["everyone", "each_person"];

function opensForOf(kind: AnyKind, raw: string | undefined): OpensFor {
  const chosen = OPENS_FOR.find((o) => o === raw) ?? kind.opensFor.default;
  if (!kind.opensFor.choices.includes(chosen)) throw new RoomRefusal(`${kind.label} opens the room only for the person who takes it.`);
  return chosen;
}

/** A live step the viewer may change, in a room they manage. */
async function managedStep(db: DbOrTx, viewer: Viewer, stepId: string): Promise<{ room: RoomRow; step: StepRow }> {
  const [step] = await db.select().from(gateSteps).where(and(eq(gateSteps.id, stepId), eq(gateSteps.organisationId, viewer.organisationId), isNull(gateSteps.removedAt)));
  if (!step) throw new RoomRefusal("That step is not in the gate any more.");
  const { room } = await requireRoomManager(db, viewer, step.roomId);
  return { room, step };
}

/**
 * The room's live gated items that need every live step (none named, or one no longer live) are pinned to
 * the step that is last now, so a step added after it asks nothing more of them. Answers how many moved.
 */
async function pinToLast(tx: Tx, room: RoomRow, live: StepRow[]): Promise<number> {
  const last = live.at(-1);
  if (!last) return 0;
  const onEvery = or(isNull(roomItems.opensAfterStepId), notInArray(roomItems.opensAfterStepId, live.map((s) => s.id)));
  const pinned = await tx
    .update(roomItems)
    .set({ opensAfterStepId: last.id })
    .where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), eq(roomItems.gated, true), isNull(roomItems.removedAt), onEvery))
    .returning({ id: roomItems.id });
  return pinned.length;
}

/** A new step in the room's gate, in the caller's checks: at the end, or just before another live step. */
async function insertStep(db: Db, viewer: Viewer, room: RoomRow, kind: AnyKind, raw: FormValues, before: string | null = null): Promise<string> {
  const config = await kind.configure(raw, { db, viewer, room, before: null });
  const opensFor = opensForOf(kind, raw.opensFor);
  const id = newId("gst");
  await db.transaction(async (tx) => {
    const live = await liveSteps(tx, room);
    if (live.length >= MAX_STEPS) throw new RoomRefusal(`A gate holds at most ${MAX_STEPS} steps.`);
    const pinned = await pinToLast(tx, room, live);
    const [last] = await tx.select({ n: max(gateSteps.position) }).from(gateSteps).where(eq(gateSteps.roomId, room.id));
    const [row] = await tx.insert(gateSteps).values({ id, organisationId: room.organisationId, roomId: room.id, position: (last?.n ?? 0) + 1, kind: kind.kind, config, opensFor, createdBy: viewer.id, updatedBy: viewer.id }).returning();
    const at = before ? live.findIndex((s) => s.id === before) : -1;
    if (at >= 0) {
      // Positions renumbered in the new order, so two steps never share one.
      const order = [...live.slice(0, at), row!, ...live.slice(at)];
      for (const [n, s] of order.entries()) await tx.update(gateSteps).set({ position: n + 1 }).where(eq(gateSteps.id, s.id));
    }
    await kind.saved?.(tx, { viewer, room, step: row!, before: null });
    await recordRoom(tx, viewer, "room.gate_step_added", room.id, { stepId: id, kind: kind.kind, opensFor, config, ...(at >= 0 ? { before } : {}), pinned });
  });
  return id;
}

/** Adds a step of a kind at the end of the room's gate, configured from the owner's form. Answers its id. */
export async function addStep(db: Db, viewer: Viewer, roomId: string, kindName: string, raw: FormValues, kinds: readonly AnyKind[] = STEPS): Promise<string> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const kind = kindOf(kinds, kindName);
  if (!kind) throw new RoomRefusal("Choose what kind of step it is.");
  return insertStep(db, viewer, room, kind, raw);
}

/** A step's configuration and whom it opens the room for, from the owner's form. */
export async function updateStep(db: Db, viewer: Viewer, stepId: string, raw: FormValues, kinds: readonly AnyKind[] = STEPS): Promise<void> {
  const { room, step } = await managedStep(db, viewer, stepId);
  const kind = kindOf(kinds, step.kind);
  if (!kind) throw new RoomRefusal("This Vulpes does not know this kind of step. Remove it, or add it again.");
  const config = await kind.configure(raw, { db, viewer, room, before: step.config });
  const opensFor = opensForOf(kind, raw.opensFor);
  await db.transaction(async (tx) => {
    const [row] = await tx.update(gateSteps).set({ config, opensFor, updatedBy: viewer.id, updatedAt: new Date() }).where(eq(gateSteps.id, step.id)).returning();
    await kind.saved?.(tx, { viewer, room, step: row!, before: { config: step.config, opensFor: step.opensFor } });
    await recordRoom(tx, viewer, "room.gate_step_changed", room.id, { stepId: step.id, kind: step.kind, opensFor, config });
  });
}

/** Moves a step one place up or down the gate. */
export async function moveStep(db: Db, viewer: Viewer, stepId: string, direction: "up" | "down"): Promise<void> {
  const { room, step } = await managedStep(db, viewer, stepId);
  await db.transaction(async (tx) => {
    const live = await liveSteps(tx, room);
    const at = live.findIndex((s) => s.id === step.id);
    const other = live[direction === "up" ? at - 1 : at + 1];
    if (at < 0 || !other) return;
    // Positions renumbered in their new order, so two steps never share one.
    const order = [...live];
    [order[at], order[direction === "up" ? at - 1 : at + 1]] = [other, step];
    for (const [n, s] of order.entries()) await tx.update(gateSteps).set({ position: n + 1 }).where(eq(gateSteps.id, s.id));
    await recordRoom(tx, viewer, "room.gate_step_moved", room.id, { stepId: step.id, direction });
  });
}

/**
 * Takes a step out of the gate. What people accepted, answered or were let in by under it stays on record.
 * The items that opened after it now open after the next live step (or every step left, when it was the
 * last): the owner's confirm names them (`itemsOpeningAfter`).
 */
export async function removeStep(db: Db, viewer: Viewer, stepId: string): Promise<void> {
  const { room, step } = await managedStep(db, viewer, stepId);
  await db.transaction(async (tx) => {
    const live = await liveSteps(tx, room);
    const next = live[live.findIndex((s) => s.id === step.id) + 1] ?? null;
    const moved = await tx
      .update(roomItems)
      .set({ opensAfterStepId: next?.id ?? null })
      .where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), eq(roomItems.opensAfterStepId, step.id)))
      .returning({ id: roomItems.id });
    await tx.update(gateSteps).set({ removedAt: new Date(), removedBy: viewer.id }).where(eq(gateSteps.id, step.id));
    await kindOf(STEPS, step.kind)?.removed?.(tx, { viewer, room, step });
    await recordRoom(tx, viewer, "room.gate_step_removed", room.id, { stepId: step.id, kind: step.kind, items: moved.map((m) => m.id), now: next?.id ?? null });
  });
}

/** The room's live items that open after this step, by name, for the confirm that removes it. */
export async function itemsOpeningAfter(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, stepId: string): Promise<Array<{ id: string; title: string }>> {
  return db
    .select({ id: roomItems.id, title: roomItems.title })
    .from(roomItems)
    .where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), eq(roomItems.opensAfterStepId, stepId), isNull(roomItems.removedAt)))
    .orderBy(asc(roomItems.position));
}

/** A step "opens after the NDA" can follow, made when the room has none: the preset's NDA, the deal's own, or starter terms. */
async function ndaStep(db: Db, viewer: Viewer, room: RoomRow, live: StepRow[]): Promise<{ id: string; added: boolean }> {
  const have = live.find((s) => NDA_KINDS.includes(s.kind));
  if (have) return { id: have.id, added: false };
  // Before any approval, which stays last: "after you approve" means after everything else too.
  const before = live.find((s) => s.kind === APPROVAL_KIND)?.id ?? null;
  const add = (kind: string, raw: FormValues) => insertStep(db, viewer, room, kindOf(STEPS, kind)!, raw, before).then((id) => ({ id, added: true }));
  const [preset] = await db
    .select({ pageId: roomPresets.termsPageId, number: versions.number })
    .from(roomPresets)
    .innerJoin(versions, and(eq(versions.organisationId, roomPresets.organisationId), eq(versions.id, roomPresets.termsVersionId), eq(versions.pageId, roomPresets.termsPageId)))
    .where(and(eq(roomPresets.organisationId, room.organisationId), eq(roomPresets.kind, room.preset)));
  // The organisation's own NDA for this kind of room, as an admin pinned it; the step's kind checks it may be shown here.
  if (preset?.pageId) return add("accept-terms", { pageId: preset.pageId, version: String(preset.number), statement: "", askAgain: "on" });
  if (room.fennecDealId && fennecPeer()) {
    const deal = await readDeal(room.organisationId, room.fennecDealId);
    if (!deal.ok) throw new RoomRefusal(`The deal's NDA could not be read from Fennec: ${LOOKUP_WORDS[deal.why]}`);
    if (!deal.answer.found) throw new RoomRefusal("Fennec has no such deal any more, so the room cannot follow its NDA.");
    const nda = deal.answer.deal.documents.find((d) => d.kind === "nda") ?? deal.answer.deal.documents.find((d) => /\bnda\b|non-disclosure|confidential/i.test(d.label));
    if (!nda) throw new RoomRefusal("This deal's pipeline in Fennec lists no NDA. Add one there, or choose \"after you approve\".");
    return add("deal-document", { kind: nda.kind, opensFor: "everyone" });
  }
  const pageId = await db.transaction(async (tx) => {
    const id = await insertPage(tx, { organisationId: room.organisationId, spaceId: room.spaceId, parentId: null, title: STARTER_TERMS_TITLE, kind: "doc" });
    await insertVersion(tx, { organisationId: room.organisationId, pageId: id, markdown: STARTER_TERMS, authorIds: [viewer.id], channel: "editor" });
    await recordRoom(tx, viewer, "room.gate_terms_started", room.id, { pageId: id });
    return id;
  });
  return add("accept-terms", { pageId, version: "", statement: "", askAgain: "on" });
}

/**
 * When a room item opens (0044; the owner's "Opens" choice): now, after the NDA, after they approve, or
 * after a step already in the gate. "After the NDA" uses the room's NDA step, else makes one (the NDA set on
 * the room's kind, the deal's own in a deal room, otherwise starter terms made as a doc in the room's space,
 * to be edited in place), placed before any approval; "after you approve" uses its approval step, else adds
 * one at the end. Answers the step it now opens after (null for now) and the step it made, if any.
 */
export async function setItemOpens(db: Db, viewer: Viewer, itemId: string, opens: OpensChoice): Promise<{ stepId: string | null; added: string | null }> {
  const { room, item } = await managedItem(db, viewer, itemId);
  const live = await liveSteps(db, room);
  let step: { id: string; added: boolean } | null = null;
  if (opens === "nda") step = await ndaStep(db, viewer, room, live);
  else if (opens === "approval") {
    const have = live.find((s) => s.kind === APPROVAL_KIND);
    step = have ? { id: have.id, added: false } : { id: await insertStep(db, viewer, room, kindOf(STEPS, APPROVAL_KIND)!, { approverId: "" }), added: true };
  } else if (opens !== "now") {
    if (!live.some((s) => s.id === opens.stepId)) throw new RoomRefusal("That step is not in the gate any more.");
    step = { id: opens.stepId, added: false };
  }
  await db.transaction(async (tx) => {
    // Only a live item, still in this room: the gate's own changes above did not move it.
    await tx.update(roomItems).set({ gated: !!step, opensAfterStepId: step?.id ?? null }).where(and(eq(roomItems.id, item.id), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)));
    await recordRoom(tx, viewer, "room.item_opens", room.id, { itemId: item.id, opens: typeof opens === "string" ? opens : "step", stepId: step?.id ?? null, was: { gated: item.gated, stepId: item.opensAfterStepId } });
  });
  return { stepId: step?.id ?? null, added: step?.added ? step.id : null };
}

/** Publishes the newest version of an "accept terms" step's doc. With "ask again" on, everyone accepts it again. */
export async function publishTerms(db: Db, viewer: Viewer, stepId: string): Promise<number> {
  const { room, step } = await managedStep(db, viewer, stepId);
  if (step.kind !== "accept-terms") throw new RoomRefusal("Only a step with terms publishes a version.");
  const before = step.config as AcceptTermsConfig;
  const cut = await checkCut(db, viewer, room, before.pageId, "latest");
  if (cut.versionId === before.versionId) return cut.number;
  const config: AcceptTermsConfig = { ...before, versionId: cut.versionId, version: cut.number };
  await db.transaction(async (tx) => {
    await tx.update(gateSteps).set({ config, updatedBy: viewer.id, updatedAt: new Date() }).where(eq(gateSteps.id, step.id));
    await recordRoom(tx, viewer, "room.gate_terms_published", room.id, { stepId: step.id, pageId: config.pageId, version: cut.number, was: before.version, askAgain: before.askAgain });
  });
  return cut.number;
}

/**
 * An approval step's decision: the person it asked, whoever the step names now, or anyone who manages the
 * room. A decision can be changed; the latest stands. Letting someone in mails them, while mail is set up.
 */
export async function decideApproval(db: Db, viewer: Viewer, approvalId: string, decision: ApprovalDecision): Promise<void> {
  const [ask] = await db.select().from(gateApprovals).where(and(eq(gateApprovals.id, approvalId), eq(gateApprovals.organisationId, viewer.organisationId)));
  if (!ask) throw new NotFoundError("page");
  const access = await roomFor(db, viewer, ask.roomId);
  if (!access) throw new NotFoundError("page");
  const [step] = await db.select().from(gateSteps).where(eq(gateSteps.id, ask.stepId));
  const named = step && ((step.config as OwnerApprovalConfig).approverId ?? access.room.ownerId);
  if (!access.manage && viewer.id !== ask.approverId && viewer.id !== named) throw new RoomRefusal("Only the person this step names, and the people who manage the room, decide who it lets in.");
  if (ask.decision === decision) return;
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(gateApprovals).set({ decision, decidedBy: viewer.id, decidedAt: now }).where(eq(gateApprovals.id, ask.id));
    await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: ask.organisationId, roomId: ask.roomId, inviteeId: ask.inviteeId, kind: decision === "approved" ? "gate.approved" : "gate.declined", data: { stepId: ask.stepId, by: viewer.id }, at: now });
    await recordRoom(tx, viewer, decision === "approved" ? "room.gate_approved" : "room.gate_declined", ask.roomId, { approvalId: ask.id, inviteeId: ask.inviteeId, was: ask.decision });
    if (decision === "approved" && mailConfig())
      await enqueueDelivery(tx, "library.deliver.email.gate-let-in", { organisationId: ask.organisationId, approvalId: ask.id }, { idempotencyKey: `gate-let-in:${ask.id}:${now.getTime()}` });
  });
}

/** The asks waiting on a decision in this room, oldest first, with whom each is from. */
export async function waitingAsks(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">) {
  return db
    .select({ ask: gateApprovals, name: invitees.name, email: invitees.email })
    .from(gateApprovals)
    .innerJoin(invitees, and(eq(invitees.organisationId, gateApprovals.organisationId), eq(invitees.id, gateApprovals.inviteeId)))
    .innerJoin(gateSteps, and(eq(gateSteps.organisationId, gateApprovals.organisationId), eq(gateSteps.id, gateApprovals.stepId)))
    .where(and(eq(gateApprovals.organisationId, room.organisationId), eq(gateApprovals.roomId, room.id), isNull(gateApprovals.decision), isNull(gateSteps.removedAt), isNull(invitees.revokedAt)))
    .orderBy(asc(gateApprovals.askedAt));
}
