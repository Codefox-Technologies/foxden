import { and, eq, inArray, sql } from "drizzle-orm";
import { topicNames } from "@/lib/audience/segments";
import type { DbOrTx } from "@/lib/db/client";
import { destinations, journeys, journeyVersions, segments, sequences, users } from "@/lib/db/schema";
import { places, segmentIdsOf, type JourneyDefinition } from "./definition";
import { JOURNEY_COPY, type Names } from "./words";

export type JourneyRow = typeof journeys.$inferSelect;
export type VersionRow = typeof journeyVersions.$inferSelect;

export interface JourneyWithVersions {
  journey: JourneyRow;
  draft: VersionRow | null;
  live: VersionRow | null;
}

export async function getJourney(dbx: DbOrTx, id: string): Promise<JourneyRow | null> {
  const [row] = await dbx.select().from(journeys).where(eq(journeys.id, id)).limit(1);
  return row ?? null;
}

/** A journey with its draft and its live version, or null. */
export async function journeyWithVersions(dbx: DbOrTx, id: string): Promise<JourneyWithVersions | null> {
  const journey = await getJourney(dbx, id);
  if (!journey) return null;
  const rows = await dbx
    .select()
    .from(journeyVersions)
    .where(and(eq(journeyVersions.journeyId, id), inArray(journeyVersions.state, ["draft", "waiting", "live"])));
  return { journey, draft: rows.find((v) => v.state === "draft" || v.state === "waiting") ?? null, live: rows.find((v) => v.state === "live") ?? null };
}

/** The version a change is made to and a screen shows first: the draft, else the live one. */
export const workingVersion = (j: Pick<JourneyWithVersions, "draft" | "live">): VersionRow | null => j.draft ?? j.live;

export async function versionsOf(dbx: DbOrTx, journeyId: string): Promise<VersionRow[]> {
  return dbx.select().from(journeyVersions).where(eq(journeyVersions.journeyId, journeyId)).orderBy(sql`${journeyVersions.number} DESC`);
}

export async function namesFor(dbx: DbOrTx, def: JourneyDefinition): Promise<Names> {
  const ref = await topicNames(dbx);
  const segmentIds = segmentIdsOf(def);
  const segs = segmentIds.length ? await dbx.select({ id: segments.id, name: segments.name }).from(segments).where(inArray(segments.id, segmentIds)) : [];
  const segmentName = new Map(segs.map((s) => [s.id, s.name]));
  const labels = new Map(places(def).map((p) => [p.step.id, p.step.label]));
  const memberIds = [...new Set(places(def).flatMap((p) => (p.step.kind === "notify" ? p.step.member_ids : [])))];
  const people = memberIds.length ? await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, memberIds)) : [];
  const memberName = new Map(people.map((u) => [u.id, u.name]));
  const destinationIds = [...new Set(places(def).flatMap((p) => (p.step.kind === "webhook" && p.step.destination_id ? [p.step.destination_id] : [])))];
  const dests = destinationIds.length ? await dbx.select({ id: destinations.id, name: destinations.name, hint: destinations.addressHint }).from(destinations).where(inArray(destinations.id, destinationIds)) : [];
  const dest = new Map(dests.map((d) => [d.id, d]));
  const sequenceIds = [...new Set(places(def).flatMap((p) => (p.step.kind === "outreach" && p.step.sequence_id ? [p.step.sequence_id] : [])))];
  const seqs = sequenceIds.length ? await dbx.select({ id: sequences.id, name: sequences.name, dailyNew: sequences.dailyNew }).from(sequences).where(inArray(sequences.id, sequenceIds)) : [];
  const seqName = new Map(seqs.map((s) => [s.id, s.name]));
  const seqDaily = new Map(seqs.map((s) => [s.id, s.dailyNew]));
  return {
    ref,
    topic: (id) => (id ? ref(id) : "a topic not chosen yet"),
    form: (id) => (id ? ref(id) : "a form not chosen yet"),
    segment: (id) => segmentName.get(id) ?? "a segment that is no longer here",
    step: (id) => labels.get(id) ?? "an email that is no longer in the journey",
    member: (id) => memberName.get(id) ?? JOURNEY_COPY.memberGone,
    destination: (id) => (id ? (dest.get(id)?.name ?? "a destination that is no longer here") : "nowhere yet"),
    destinationHost: (id) => (id ? (dest.get(id)?.hint.split(",")[0]?.trim() ?? null) : null),
    sequence: (id) => (id ? (seqName.get(id) ?? "a sequence that is no longer here") : "not chosen yet"),
    sequenceDaily: (id) => (id ? (seqDaily.get(id) ?? null) : null),
    zone: def.time_zone,
  };
}
