import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { noticeSettings, type WaitingEvery } from "@/lib/db/schema";
import { lookAgain } from "@/lib/waiting/schedule";
import { organisationDefaults, WAITING_EVERY } from "./defaults";

type Person = { id: string; organisationId: string };

interface NoticeSettings {
  watchOwn: boolean;
  waitingEvery: WaitingEvery;
  ownWaiting: boolean;
}

export async function noticeSettingsOf(db: DbOrTx, user: Person): Promise<NoticeSettings> {
  const [row] = await db.select().from(noticeSettings).where(and(eq(noticeSettings.organisationId, user.organisationId), eq(noticeSettings.userId, user.id)));
  const waitingEvery = row?.waitingEvery ?? (await organisationDefaults(db, user.organisationId)).waitingEvery;
  return { watchOwn: row?.watchOwn ?? true, waitingEvery, ownWaiting: row?.waitingEvery != null };
}

export interface SettingsChange {
  watchOwn?: boolean;
  /** null: back to the organisation's. */
  waitingEvery?: WaitingEvery | null;
}

export async function setNoticeSettings(db: DbOrTx, user: Person, change: SettingsChange): Promise<void> {
  if (change.waitingEvery != null && !(WAITING_EVERY as readonly string[]).includes(change.waitingEvery)) throw new Error("Choose daily, weekly or off.");
  const set = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
  await db
    .insert(noticeSettings)
    .values({ organisationId: user.organisationId, userId: user.id, ...set })
    .onConflictDoUpdate({ target: [noticeSettings.organisationId, noticeSettings.userId], set: { ...set, updatedAt: new Date() } });
  // Their summary of what waits is due by how often: it is looked at again on the lane's next run.
  if (change.waitingEvery !== undefined) await lookAgain(db, { organisationId: user.organisationId, userId: user.id });
}
