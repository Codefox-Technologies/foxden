import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { defaultSender } from "@/lib/mail/senders";
import { NO_DEFAULT_SENDER, sendTestEmail, type TestSent } from "@/lib/mail/test-send";

/** To the person who asked and nobody else, through this service even when it is not in use. */
export async function sendServiceTest(db: Db, by: User, serviceId: string, now: Date = new Date()): Promise<Refused | TestSent> {
  const sender = await defaultSender(db);
  if (!sender) return { error: NO_DEFAULT_SENDER };
  return sendTestEmail(db, by, sender.id, now, { serviceId });
}
