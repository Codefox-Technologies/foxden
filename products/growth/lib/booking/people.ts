import { asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { arcticLink } from "@/lib/outbound/arctic";

export interface BookingPerson {
  id: string;
  name: string;
}

export const bookingOn = (): boolean => arcticLink() !== null;

/**
 * The people a booking link may name: everyone here who is a person, while Growth is linked to Arctic. Whether each
 * has a booking page is asked when the email or the page is checked, so a list is never held up by another server.
 */
export async function bookingPeople(db: DbOrTx): Promise<BookingPerson[]> {
  if (!bookingOn()) return [];
  return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.kind, "person")).orderBy(asc(users.name), asc(users.id)).limit(200);
}
