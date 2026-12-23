"use server";

import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { offerMeeting, type BookingOffer, type BookingRecord } from "@/modules/integrations/arctic/booking";

export async function offerMeetingAction(record: BookingRecord): Promise<BookingOffer | null> {
  const user = await requireUser();
  const kind = record?.kind;
  if ((kind !== "lead" && kind !== "deal" && kind !== "contact") || typeof record.id !== "string") return null;
  return offerMeeting(db, user, { kind, id: record.id });
}
