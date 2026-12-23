import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { inbox, inboxConn } from "@/lib/notifications/service";
import type { AreaNotice } from "@/lib/notifications/tell";

/** To every person who can use Growth, never to an agent: the shared `tell` helpers reach managers or one person only. */
export async function tellPeople(dbx: DbOrTx, notice: AreaNotice): Promise<void> {
  const to = (await dbx.select({ id: users.id }).from(users).where(eq(users.kind, "person"))).map((u) => u.id);
  if (to.length) await inbox.notify(inboxConn(dbx), { ...notice, to });
}
