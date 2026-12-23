import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { listDashboardLayouts } from "@/lib/dashboards/commands";
import { ApiError } from "./errors";
import { issuesText } from "./schemas";
import { apiRead } from "./operations";

/**
 * A widget's definition is given to its dashboard's owner only: a shared widget's board list could name a
 * board someone else can't read.
 */
export const ListDashboardsInput = z.object({}).strict();

export async function listDashboardsOp(actor: Actor, raw: unknown) {
  const r = ListDashboardsInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead(async (tx) => ({
    dashboards: (await listDashboardLayouts(tx, actor)).map((d) => ({
      id: d.id, key: d.key, name: d.name, scope: d.visibility === "workspace" ? "shared" : "personal", owner: d.ownerName, mine: d.mine, updatedAt: d.updatedAt,
      widgets: d.widgets.map((w) => ({ id: w.id, kind: w.kind, title: w.title, position: w.position, width: w.width, definition: w.definition })),
    })),
  }));
}
