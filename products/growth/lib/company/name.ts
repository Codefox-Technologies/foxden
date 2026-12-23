import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { HEAD } from "@/lib/brand/head";
import { HOLD_REFUSE, mustAsk, type Via } from "@/lib/outward/hold";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { workspaceProfile } from "@/lib/settings/workspace";

export const COMPANY_NAME_MAX = 120;

/** The name this install keeps for its company (`instance_settings.org_name`), or null where none is set. */
export async function ownCompanyName(db: DbOrTx): Promise<string | null> {
  const [row] = await db.select({ name: instanceSettings.orgName }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.name?.trim() || null;
}

/**
 * The company's name: Foxden Admin's while connected, else this install's own, else the app's. It waits for Admin's
 * first answer, so the first email a worker sends or freezes after it starts carries Admin's name.
 */
export async function companyName(db: DbOrTx): Promise<string> {
  const own = (await ownCompanyName(db)) ?? HEAD.name;
  return (await workspaceProfile())?.name ?? own;
}

export const COMPANY_IN_ADMIN = "Your company's name is set in Foxden Admin.";

/**
 * Changes the company's name, for a person who can manage a Growth running alone (connected, Admin holds it). Blank
 * clears it. The name is public on every live page, form and email, so while the hold is on a tool's rename is
 * refused, a manager's own assistant's too.
 */
export async function renameCompany(db: Db, by: User, raw: string, via: Via): Promise<Refused | { changed: boolean; name: string | null }> {
  if (!canManage(by)) return { error: MANAGE_REFUSAL };
  if (settingsInAdmin().company) return { error: COMPANY_IN_ADMIN };
  if (await mustAsk(db, by, via)) return { error: HOLD_REFUSE.rename };
  const changed = await setCompanyName(db, by, raw);
  return { changed, name: await ownCompanyName(db) };
}

/** Blank clears it. Answers whether it changed. */
export async function setCompanyName(db: Db, by: { id: string }, raw: string): Promise<boolean> {
  const name = raw.trim().slice(0, COMPANY_NAME_MAX) || null;
  return db.transaction(async (tx) => {
    const before = await ownCompanyName(tx);
    if (before === name) return false;
    await tx.update(instanceSettings).set({ orgName: name, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "company.renamed", targetType: "company", targetId: "default" });
    return true;
  });
}
