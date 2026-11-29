import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { audit, organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { workspaceProfile } from "@/lib/settings/workspace";
import type { Viewer } from "@/lib/spaces/access";
import { SettingRefused } from "@/lib/suite/settings";

/** What Library calls a company that has no name anywhere. */
export const NO_COMPANY_NAME = "Vulpes Library";

/** Pure: Admin's name for the company while it gives one, else Library's own stored name, else `NO_COMPANY_NAME`. */
export const pickCompanyName = (admin: string | null | undefined, own: string | null | undefined): string => admin?.trim() || own?.trim() || NO_COMPANY_NAME;

/**
 * The company's one name, wherever Library says it: Settings (Company, Brand), PDFs, rooms, shares and every mail
 * about them. Connected to Foxden Admin it is Admin's (its workspace profile, waiting only on a cold cache, so a
 * worker's first mail says what the screens say); otherwise, or while Admin has never answered, Library's own.
 */
export async function companyName(db: DbOrTx, organisationId: string): Promise<string> {
  const [[row], profile] = await Promise.all([db.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, organisationId)), workspaceProfile()]);
  return pickCompanyName(profile?.name, row?.name);
}

/** The longest name a company may have here. */
export const COMPANY_NAME_MAX = 120;

/**
 * Renames the company, a manager's (Settings, Company), for a Library running alone: connected to Foxden Admin the
 * name is Admin's and reaches Library through the workspace profile, so the screen draws no field and this is never
 * called. The stored name is what mail, rooms and PDFs say wherever no brand name is set. Unchanged writes nothing.
 * Audited. Answers whether it changed.
 */
export async function renameCompany(db: DbOrTx, manager: Viewer, name: string): Promise<boolean> {
  if (manager.role !== "admin") throw new SettingRefused("Only a manager can change the company's name.");
  const next = name.trim().replace(/\s+/g, " ");
  if (!next) throw new SettingRefused("Give the company a name.");
  if (next.length > COMPANY_NAME_MAX) throw new SettingRefused(`A company's name is ${COMPANY_NAME_MAX} characters at most.`);
  return db.transaction(async (tx) => {
    const [me] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, manager.id));
    if (me?.kind !== "person") throw new SettingRefused("The company's name is changed by a person, on Settings.");
    const [row] = await tx.select({ name: organisations.name }).from(organisations).where(eq(organisations.id, manager.organisationId)).for("update");
    if (!row || row.name === next) return false;
    await tx.update(organisations).set({ name: next }).where(eq(organisations.id, manager.organisationId));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: manager.organisationId, actorId: manager.id, action: "organisation.rename", subjectKind: "organisation", subjectId: manager.organisationId, detail: { from: row.name, to: next } });
    return true;
  });
}
