import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { parsePagesOff, readSidebarLayout, type SidebarLayout } from "./pages";
import { SettingsError, getSettings, setSetting } from "./registry";

/** The sidebar `userId` keeps for themselves: empty order and off while they have none. */
export async function sidebarLayoutFor(db: DbOrTx, userId: string): Promise<SidebarLayout> {
  const [row] = await db.select({ layout: users.sidebarLayout }).from(users).where(eq(users.id, userId)).limit(1);
  return readSidebarLayout(row?.layout);
}

export type SidebarLayoutInput = { order?: unknown; off?: unknown; reset?: boolean; teamOff?: unknown };

/**
 * Save the caller's own sidebar (Corwin). `order` and `off` each
 * replace that half of what they keep now, as page keys; `reset` goes back to
 * the usual sidebar. Only theirs, so no role check: the workspace's pages_off
 * still wins on screen. One `sidebar.layout_set` audit row. Returns the layout.
 *
 * `teamOff`, an admin's (Corwin: "Hide for the team" in a sidebar
 * item's menu), replaces the pages nobody on the workspace sees, the
 * `pages_off` setting, through the setting's own refusals and audit row.
 */
export async function setSidebarLayout(db: DbOrTx, viewer: { id: string; role?: string }, input: SidebarLayoutInput): Promise<SidebarLayout> {
  const refuse = (message: string): never => { throw new SettingsError(message); };
  if (input.teamOff !== undefined) {
    if (viewer.role !== "admin") refuse("Only a manager hides a page for the team. Hide it from your own sidebar with off.");
    await setSetting(db, "pages_off", parsePagesOff(input.teamOff, refuse), viewer.id);
    if (input.order === undefined && input.off === undefined && !input.reset) return sidebarLayoutFor(db, viewer.id);
  }
  const before = await sidebarLayoutFor(db, viewer.id);
  const after: SidebarLayout | null = input.reset ? null : {
    order: input.order === undefined ? before.order : parsePagesOff(input.order, refuse),
    off: input.off === undefined ? before.off : parsePagesOff(input.off, refuse),
  };
  await db.update(users).set({ sidebarLayout: after }).where(eq(users.id, viewer.id));
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "sidebar.layout_set",
    entityType: "user",
    entityId: viewer.id,
    before: { sidebarLayout: before },
    after: { sidebarLayout: after },
  });
  return after ?? { order: [], off: [] };
}

/** One page hidden for the team, or shown again, keeping the rest of `pages_off` (the sidebar item's menu). */
export async function hidePageForTeam(db: DbOrTx, viewer: { id: string; role?: string }, page: string, hidden: boolean): Promise<void> {
  const { pagesOff } = await getSettings(db);
  const next = hidden ? [...new Set([...pagesOff, page])] : pagesOff.filter((key) => key !== page);
  await setSidebarLayout(db, viewer, { teamOff: next });
}
