import { and, eq } from "drizzle-orm";
import type { NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { inbox, inboxConn, settleAsks } from "./service";
import type { AreaTopicId } from "./topics";

/**
 * How an area of release 2 tells a person something in the bell: a notice written as it reads (its sentence, where it
 * leads, its colour), in the caller's transaction, on one of the shared topics its `lib/<area>/topics.ts` names.
 * `groupKey` folds unread notices about one thing into one, counted ("survey:<id>": one note per survey). Release 1's
 * events keep their own `tell` (`./service.ts`).
 */
export interface AreaNotice {
  topic: AreaTopicId;
  tone: NoticeTone;
  title: string;
  body?: string | null;
  /** A path in Growth. */
  href: string;
  groupKey?: string | null;
}

/** Every person who can manage Growth (never an agent): the ones who release, resume and put things right. */
export async function managerIds(dbx: DbOrTx): Promise<string[]> {
  return (await dbx.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.kind, "person")))).map((u) => u.id);
}

export async function tellManagers(dbx: DbOrTx, notice: AreaNotice): Promise<void> {
  const to = await managerIds(dbx);
  if (to.length) await inbox.notify(inboxConn(dbx), { ...notice, to });
}

/**
 * Tells one person, unless it is `by`: whoever did a thing is never told of it (a manager who asked through an assistant, then released it on its page).
 * An answer also settles the ask it answers for the other managers, whoever asked; not where the ask `waits` on.
 */
export async function tellPerson(dbx: DbOrTx, userId: string | null | undefined, notice: AreaNotice, by?: string, waits = false): Promise<void> {
  if (notice.topic === "answers" && !waits) await settleAsks(dbx, { topic: "asks", href: notice.href, groupKey: notice.groupKey?.replace(/:answer$/, "") });
  if (userId && userId !== by) await inbox.notify(inboxConn(dbx), { ...notice, to: [userId] });
}
