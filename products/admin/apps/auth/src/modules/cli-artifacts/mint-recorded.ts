import type { Db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import { mintInstallCode, TEAM_CODE_MAX_USES } from "./service";

/**
 * Mint a foxden install code and record who did, the console's form and Admin's MCP tool alike. The code itself is
 * never in the audit row: that table is read by everyone with console access and kept for years. Answers the code
 * once; only its hash is stored.
 */
export async function mintRecordedInstallCode(
  db: Db,
  input: { orgId: string; label: string | null; team: boolean; actorIdentityId: string },
): Promise<{ id: string; code: string; expiresAt: Date }> {
  const minted = await mintInstallCode(db, {
    orgId: input.orgId,
    createdBy: input.actorIdentityId,
    label: input.label,
    ...(input.team ? { short: true, maxUses: TEAM_CODE_MAX_USES } : {}),
  });
  await writeAudit(db, {
    actorIdentityId: input.actorIdentityId,
    action: "install_code.created",
    entityType: "cli_install_code",
    entityId: minted.id,
    after: { orgId: input.orgId, label: input.label, kind: input.team ? "team" : "single" },
  });
  return minted;
}

