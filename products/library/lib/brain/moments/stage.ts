/**
 * `fennec.deal.stage_changed` queues the run of the client space's overview page (`queuePage`), which
 * reads Fennec again and writes.
 * - Won is Fennec's word (`status`), never a stage's name; the event carries ids only.
 * - Placed by the space's link to the deal or its company, never by a name; no space is ever made.
 * - `skipped` while client pages are off or do not show the stage (`showStage`): the page is every
 * reader's, and Fennec shows a deal only to whom it lets.
 * - The newest move is kept per deal (`brain_deal_moves`, by Fennec's time), so an older one arriving
 * later queues nothing.
 * - Only what moved while the moment is on, in the organisation and in the space.
 */
import type { FennecDeal, FennecDealAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainDealMoves, spaces, spaceTypes } from "@/lib/db/schema";
import { LOOKUP_WORDS, readDeal, type Looked } from "@/lib/integrations/fennec/lookup";
import { brainIdentity, type IdentityDeps } from "../identity";
import { brainFiling, brainFilingWords } from "../listen/may-file";
import { queuePage } from "../page/keep";
import { orgSwitch, pageOptions, whyOff } from "../settings";
import type { InboxRow, MomentResult } from "./dispatch";
import { momentOnSince } from "./receive";
import { MomentWaits } from "./registry";

interface DealStageChange {
  organisationId: string;
  /** The producer's id for the event: what breaks a tie between two moves at the same moment, and how a retry knows its own. */
  eventId: string;
  dealId: string;
  pipelineId: string | null;
  fromStageId: string | null;
  toStageId: string;
  /** When Fennec says it moved. Order is not guaranteed: the newest heard wins, and the deal is read again before acting. */
  occurredAt: Date;
}

export interface StageDeps extends IdentityDeps {
  env?: Env;
  readDeal?: (organisationId: string, dealId: string) => Promise<Looked<FennecDealAnswer>>;
}

/** The most spaces one deal's move refreshes: the deal's own space and its company's, with room for a duplicate link. */
const STAGE_SPACES_MAX = 5;

const noPlace = (result: string, detail?: Record<string, unknown>): MomentResult => ({ status: "no-place", result, detail });

/** Whether a move newer than this one (by Fennec's time, then the event's id) is kept for the deal already. */
async function newerKept(db: Db, change: DealStageChange): Promise<boolean> {
  const [row] = await db
    .select({ eventId: brainDealMoves.eventId })
    .from(brainDealMoves)
    .where(
      and(
        eq(brainDealMoves.organisationId, change.organisationId),
        eq(brainDealMoves.dealId, change.dealId),
        sql`(${brainDealMoves.occurredAt}, ${brainDealMoves.eventId}) > (${change.occurredAt.toISOString()}::timestamptz, ${change.eventId}::text)`,
      ),
    );
  return !!row;
}

/**
 * Only over an older move. False when a newer one was kept meanwhile; true when this one is kept, now or
 * by an earlier try of the same event.
 */
async function keepMove(db: Db, change: DealStageChange, deal: FennecDeal): Promise<boolean> {
  const values = { organisationId: change.organisationId, dealId: change.dealId, companyId: deal.company?.id ?? null, eventId: change.eventId, occurredAt: change.occurredAt, toStageId: change.toStageId, status: deal.status, updatedAt: new Date() };
  const kept = await db
    .insert(brainDealMoves)
    .values(values)
    .onConflictDoUpdate({
      target: [brainDealMoves.organisationId, brainDealMoves.dealId],
      set: { companyId: values.companyId, eventId: values.eventId, occurredAt: values.occurredAt, toStageId: values.toStageId, status: values.status, updatedAt: values.updatedAt },
      setWhere: sql`(${brainDealMoves.occurredAt}, ${brainDealMoves.eventId}) < (excluded.occurred_at, excluded.event_id)`,
    })
    .returning({ eventId: brainDealMoves.eventId });
  if (kept.length) return true;
  const [now] = await db.select({ eventId: brainDealMoves.eventId }).from(brainDealMoves).where(and(eq(brainDealMoves.organisationId, change.organisationId), eq(brainDealMoves.dealId, change.dealId)));
  return now?.eventId === change.eventId;
}

/** The spaces the deal's page is kept in: shared, of a type for one outside party, linked to the deal or to its company. */
async function placesOf(db: Db, organisationId: string, deal: FennecDeal): Promise<Array<{ id: string; name: string }>> {
  return db
    .select({ id: spaces.id, name: spaces.name })
    .from(spaces)
    .innerJoin(spaceTypes, and(eq(spaceTypes.organisationId, spaces.organisationId), eq(spaceTypes.id, spaces.typeId)))
    .where(
      and(
        eq(spaces.organisationId, organisationId),
        eq(spaces.kind, "shared"),
        eq(spaceTypes.forOneParty, true),
        eq(spaceTypes.linkApp, "fennec"),
        or(
          and(eq(spaceTypes.linkRecordType, "deal"), eq(spaces.linkedRecordId, deal.id)),
          deal.company ? and(eq(spaceTypes.linkRecordType, "company"), eq(spaces.linkedRecordId, deal.company.id)) : undefined,
        ),
      ),
    )
    .orderBy(asc(spaces.id))
    .limit(STAGE_SPACES_MAX);
}

/** Never a model call here, and nothing written to a page: the page's run does that. */
async function dealStageChanged(db: Db, change: DealStageChange, deps: StageDeps = {}): Promise<MomentResult> {
  const e = deps.env ?? env();
  const { organisationId, dealId } = change;
  const ids = { dealId, toStageId: change.toStageId };
  // Nothing to show anything on: the client pages part off (or AI off, which it needs), or not showing the stage.
  const pageOff = await whyOff(db, organisationId, "page", null, e);
  if (pageOff) return { status: "skipped", result: pageOff === "ai-off" ? "ai-off" : "page-off", detail: ids };
  if (!pageOptions((await orgSwitch(db, organisationId, "page")).options).showStage) return { status: "skipped", result: "stage-hidden", detail: ids };
  // Only what moved while the moment was on here.
  const since = await momentOnSince(db, organisationId, "fennec-stage", null);
  if (!since) return { status: "skipped", result: "switched-off", detail: ids };
  if (change.occurredAt <= since) return { status: "skipped", result: "moved-before-on", detail: ids };
  if (await newerKept(db, change)) return { status: "done", result: "older", detail: ids };

  // A hint, not the state: Fennec says now where the deal stands, whose it is, and whether it is won.
  const got = await (deps.readDeal ?? ((o: string, d: string) => readDeal(o, d)))(organisationId, dealId);
  if (!got.ok) {
    if (got.why === "not_configured") return { status: "skipped", result: "fennec-not-linked", detail: ids };
    throw new MomentWaits(`Fennec could not be asked about the deal: ${LOOKUP_WORDS[got.why]}`);
  }
  if (!got.answer.found) return noPlace("deal-gone", ids);
  const deal = got.answer.deal;
  const places = await placesOf(db, organisationId, deal);
  if (!places.length) return noPlace("no-space", ids);
  const identity = await brainIdentity(db, organisationId, deps);
  if (!identity.ok) throw new MomentWaits(identity.words);
  if (!(await keepMove(db, change, deal))) return { status: "done", result: "older", detail: ids };

  const won = deal.status === "won";
  const queued: string[] = [];
  const later: string[] = [];
  let refused: MomentResult | null = null;
  for (const space of places) {
    const here = await momentOnSince(db, organisationId, "fennec-stage", space.id);
    if (!here) {
      refused ??= { status: "skipped", result: "space-off", detail: { ...ids, spaceId: space.id } };
      continue;
    }
    if (change.occurredAt <= here) {
      refused ??= { status: "skipped", result: "moved-before-on", detail: { ...ids, spaceId: space.id } };
      continue;
    }
    const how = await brainFiling(db, identity.viewer, space.id);
    if (how !== "version" && how !== "proposal") {
      const words = brainFilingWords(how, space.name);
      refused ??= noPlace(how, { ...ids, spaceId: space.id, why: words.why, fix: words.fix });
      continue;
    }
    const q = await queuePage(db, organisationId, space.id, "stage", { env: e });
    if (q.queued) queued.push(space.id);
    // At the hour's ceiling: the page's sweep finds this move on a later round (`movedSince`).
    else if (q.why === "ceiling") later.push(space.id);
    else refused ??= { status: "skipped", result: q.why === "switched-off" ? "page-off" : q.why, detail: { ...ids, spaceId: space.id } };
  }
  if (queued.length) return { status: "done", result: "page-queued", detail: { ...ids, spaceIds: queued, won } };
  if (later.length) return { status: "done", result: "page-later", detail: { ...ids, spaceIds: later, won } };
  return refused!;
}

export async function noteStageChange(db: Db, row: InboxRow, deps: StageDeps = {}): Promise<MomentResult> {
  const s = row.subject;
  const d = row.data as { fromStageId?: unknown; toStageId?: unknown };
  return dealStageChanged(
    db,
    {
      organisationId: row.organisationId,
      eventId: row.eventId,
      dealId: s.dealId!,
      pipelineId: s.pipelineId ?? null,
      fromStageId: typeof d.fromStageId === "string" ? d.fromStageId : null,
      toStageId: String(d.toStageId),
      occurredAt: row.occurredAt,
    },
    deps,
  );
}
