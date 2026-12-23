import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { openAccount } from "./accounts";
import { adapterFor } from "./platforms";
import { LIMITS } from "./platforms/limits";
import { isAdPlatformError, type RemoteTarget } from "./platforms/types";
import { CONVERSION_REFUSE } from "./words";

/**
 * A LinkedIn conversion rule is a setting inside the company's own ad account, not a send, so a person who can manage
 * Growth makes it and it is not held.
 */

export async function conversionTargets(db: Db, accountId: string, now: Date = new Date()): Promise<Refused | { platform: string; targets: RemoteTarget[] }> {
  const opened = await openAccount(db, accountId);
  if ("error" in opened) return opened;
  if (!opened.row.uses.includes("conversions")) return { error: CONVERSION_REFUSE.noAccount };
  try {
    return { platform: opened.account.platform, targets: await adapterFor(opened.conn.platform)!.listTargets(opened.conn, opened.account, now) };
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    return { error: CONVERSION_REFUSE.targetsFailed(LIMITS[opened.account.platform].label, err.detail) };
  }
}

export const LINKEDIN_RULE_TYPES = ["SIGN_UP", "LEAD", "QUALIFIED_LEAD", "PURCHASE"] as const;

export async function makeLinkedInRule(db: Db, by: User, accountId: string, input: { name: unknown; type: unknown }, now: Date = new Date()): Promise<Refused | RemoteTarget> {
  if (by.kind === "agent" || !canManage(by)) return { error: CONVERSION_REFUSE.makeRule };
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) return { error: CONVERSION_REFUSE.name };
  if (!LINKEDIN_RULE_TYPES.includes(input.type as (typeof LINKEDIN_RULE_TYPES)[number])) return { error: CONVERSION_REFUSE.ruleType };
  const opened = await openAccount(db, accountId);
  if ("error" in opened) return opened;
  if (opened.account.platform !== "linkedin") return { error: CONVERSION_REFUSE.rule };
  try {
    const made = await adapterFor(opened.conn.platform)!.makeRule(opened.conn, opened.account, { name, type: String(input.type) }, now);
    await writeAudit(db, { actor: { type: "user", id: by.id }, action: "paid.linkedin_rule_made", targetType: "ad_account", targetId: accountId });
    return made;
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    return { error: `LinkedIn did not make the rule: ${err.detail}` };
  }
}
