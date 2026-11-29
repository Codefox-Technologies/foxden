"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { db, type DbOrTx } from "@/db/client";
import { requireUser } from "@/lib/session";
import { deleteView, pinView, saveView, type SaveViewInput, type Viewer } from "@/modules/saved-views/service";

/**
 * Every list's Views menu (Corwin): the same service as the MCP tools,
 * so the refusals and the audit rows are the same. Each revalidates the whole
 * layout, because a pinned view is a row in the sidebar.
 */
async function run(write: (tx: DbOrTx, viewer: Viewer) => Promise<unknown>, fallback: string): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => write(tx, { id: user.id, role: user.role }));
  } catch (err) {
    return actionError(err, fallback);
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function saveViewAction(input: SaveViewInput): Promise<ActionState> {
  return run((tx, viewer) => saveView(tx, viewer, input), "The view could not be saved.");
}

export async function deleteViewAction(viewId: string): Promise<ActionState> {
  return run((tx, viewer) => deleteView(tx, viewer, viewId), "The view could not be deleted.");
}

export async function pinViewAction(viewId: string, pinned: boolean): Promise<ActionState> {
  return run((tx, viewer) => pinView(tx, viewer, viewId, pinned), "The view could not be pinned.");
}
