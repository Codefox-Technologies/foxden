"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { hidePageForTeam, setSidebarLayout, type SidebarLayoutInput } from "@/modules/settings/sidebar-layout";

/**
 * The sidebar's Customise menu: the signed-in person's own order and hidden
 * pages. The same service as `set_sidebar_layout`, so its refusals and audit
 * rows are the same.
 */
export async function saveSidebarLayoutAction(input: SidebarLayoutInput): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => setSidebarLayout(tx, user, input));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // The rail is the layout's, on every page.
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * A sidebar item's "Hide for the team", and "Show for the team" where a
 * hidden page is listed (Corwin): an admin's, the `pages_off` setting,
 * through the same service as `set_sidebar_layout`'s teamOff.
 */
export async function setPageForTeamAction(page: string, hidden: boolean): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => hidePageForTeam(tx, user, page, hidden));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return { ok: true };
}
