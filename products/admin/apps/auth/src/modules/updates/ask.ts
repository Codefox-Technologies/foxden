import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import { isMirroredApp } from "@/modules/mirror/service";
import { askProductToRestart, askProductToUpdate, type AskedToUpdate } from "./suite";

/** The console's action and the MCP tool both come here, so the check, the ask and the audit row are one copy. */
export async function askProductAndRecord(
  db: Db,
  input: { app: string; kind: "update" | "restart"; actorIdentityId: string },
): Promise<AskedToUpdate> {
  const app = input.app as AppId;
  if (!isMirroredApp(app)) return { ok: false, error: "That is not a product on this server." };
  const asked = input.kind === "update" ? await askProductToUpdate(app) : await askProductToRestart(app);
  if (!asked.ok) return asked;
  await writeAudit(db, {
    actorIdentityId: input.actorIdentityId,
    action: input.kind === "update" ? "product.update_requested" : "product.restart_requested",
    entityType: "product",
    entityId: app,
    after: { app },
  });
  return { ok: true };
}
