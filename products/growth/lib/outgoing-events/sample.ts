import { and, eq } from "drizzle-orm";
import { companyName } from "@/lib/company/name";
import type { DbOrTx } from "@/lib/db/client";
import { destinationEvents, type DestinationKind } from "@/lib/db/schema";
import type { PostMessage } from "@/lib/destinations/messages";
import { CATALOGUE, EXAMPLE_CONTACT, isEventType, takes, wordsOf, type EventType } from "./catalogue";
import { eventBody } from "./emit";
import { EVENTS_REFUSE, SEE_IT } from "./words";

/**
 * Send a sample: a post of a chosen type marked `"test": true`, with the catalogue's example and a made-up person
 * (never a real contact), shaped exactly as a real one for this destination. It goes through the destinations' own
 * test, one a minute per destination.
 */

/** Why this destination may not take a sample of this type, or null. */
export async function sampleRefusal(dbx: DbOrTx, dest: { id: string; kind: DestinationKind }, type: unknown): Promise<string | null> {
  if (!isEventType(type)) return EVENTS_REFUSE.unknown(String(type));
  if (!takes(dest.kind, type)) return EVENTS_REFUSE.channel;
  const [chosen] = await dbx.select({ type: destinationEvents.eventType }).from(destinationEvents).where(and(eq(destinationEvents.destinationId, dest.id), eq(destinationEvents.eventType, type))).limit(1);
  return chosen ? null : EVENTS_REFUSE.notChosen;
}

export async function sampleMessage(dbx: DbOrTx, dest: { carriesEmail: boolean }, type: EventType): Promise<PostMessage> {
  const entry = CATALOGUE[type];
  const contact = { id: EXAMPLE_CONTACT.id, email: EXAMPLE_CONTACT.email, fennecId: EXAMPLE_CONTACT.fennec_id };
  const { body, who, link } = eventBody(type, { subject: entry.example.subject as never, data: entry.example.data as never, contact, test: true }, dest.carriesEmail);
  const line = (entry.line as (d: unknown, who: string | null) => string)(entry.example.data, who);
  return { lines: [`A sample: ${line}`], link: { label: SEE_IT, url: link }, footer: await companyName(dbx), data: body };
}

export const sampleSummary = (type: EventType): string => `A sample: ${wordsOf(type).label}`.slice(0, 120);
