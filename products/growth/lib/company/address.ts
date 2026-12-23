import { mustAsk, type Via } from "@/lib/outward/hold";
import { eq } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { workspaceProfile } from "@/lib/settings/workspace";

/**
 * The company's postal address, which every marketing email carries in its footer once set (the law in many places
 * asks for one). Without it a send still goes, unless the workspace turned on `refuseWithoutAddress`.
 * While Foxden Admin is connected the address is set there and read from the workspace profile; alone, Growth keeps
 * its own. The one kept before connecting stays in use until Admin has one, so no email loses its footer. Reading is
 * for anyone who can use Growth; changing it is a manager's.
 */

export const ADDRESS_MAX = 500;
export const ADDRESS_LINES = 6;

export const ADDRESS_REFUSAL = `Only a person who can manage ${HEAD.name} can change the company's postal address.`;

export const ADDRESS_IN_ADMIN = "Your company's postal address is set in Foxden Admin, on Company.";

/** Foxden Admin's while connected and set there, else this install's own. Null while none is set. */
export async function companyAddress(db: DbOrTx): Promise<string | null> {
  return (await workspaceProfile())?.postalAddress ?? (await ownCompanyAddress(db));
}

/** The address this install keeps (`instance_settings.postal_address`), or null where none is set. */
export async function ownCompanyAddress(db: DbOrTx): Promise<string | null> {
  const [row] = await db.select({ address: instanceSettings.postalAddress }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.address?.trim() || null;
}

export function addressLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Blank clears it. */
export async function setCompanyAddress(db: Db, by: User, raw: string): Promise<Refused | { changed: boolean; address: string | null }> {
  if (!canManage(by)) return { error: ADDRESS_REFUSAL };
  if (settingsInAdmin().company) return { error: ADDRESS_IN_ADMIN };
  return setOwnAddress(db, by, raw);
}

export async function setOwnAddress(db: Db, by: { id: string }, raw: string): Promise<Refused | { changed: boolean; address: string | null }> {
  const lines = addressLines(raw);
  if (lines.length > ADDRESS_LINES) return { error: `Keep the address to ${ADDRESS_LINES} lines or fewer.` };
  const address = lines.join("\n") || null;
  if (address && address.length > ADDRESS_MAX) return { error: `Keep the address under ${ADDRESS_MAX} characters.` };
  // A control character would end the footer's line in a mail client's text part.
  // eslint-disable-next-line no-control-regex
  if (address && /[\u0000-\u0009\u000b-\u001f\u007f]/.test(address)) return { error: `The address has a character ${HEAD.name} cannot print. Type it again.` };
  return db.transaction(async (tx) => {
    const before = await ownCompanyAddress(tx);
    if (before === address) return { changed: false, address };
    await tx.update(instanceSettings).set({ postalAddress: address, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "company.address_set", targetType: "company", targetId: "default", meta: { set: address !== null } });
    return { changed: true, address };
  });
}

export const ADDRESS_CHECK = {
  advice: "No postal address yet: this email goes without one in its footer. The law in many places asks marketing mail to carry one. Add it on Settings, Sending.",
  block: "Add the company's postal address on Settings, Sending: this workspace refuses to send without one.",
} as const;

/** Off by default. */
export async function refuseWithoutAddress(db: DbOrTx): Promise<boolean> {
  const [row] = await db.select({ on: instanceSettings.refuseWithoutAddress }).from(instanceSettings).where(eq(instanceSettings.id, "default")).limit(1);
  return row?.on ?? false;
}

export const ADDRESS_RULE_BY_TOOL = "While what assistants ask waits for a person, a tool cannot turn off Refuse to send without a postal address: a person does it on Settings, Sending.";

/** Read before anything is written. Null when it would not be refused. */
export async function addressRuleRefusal(dbx: DbOrTx, by: User, on: boolean, via: Via = "screen"): Promise<string | null> {
  if (!canManage(by)) return ADDRESS_REFUSAL;
  if ((await refuseWithoutAddress(dbx)) === on) return null;
  // Off lets more go: a tool's move to it, while the hold is on, is a person's (the defaults review, M1).
  return !on && (await mustAsk(dbx, by, via)) ? ADDRESS_RULE_BY_TOOL : null;
}

export async function setRefuseWithoutAddress(db: Db, by: User, on: boolean, via: Via = "screen"): Promise<Refused | { changed: boolean; on: boolean }> {
  return db.transaction((tx) => setRefuseWithoutAddressIn(tx, by, on, via));
}

/** The same, in the caller's transaction: Compliance's presets apply it beside other switches, all or nothing. */
export async function setRefuseWithoutAddressIn(tx: Tx, by: User, on: boolean, via: Via): Promise<Refused | { changed: boolean; on: boolean }> {
  const refused = await addressRuleRefusal(tx, by, on, via);
  if (refused) return { error: refused };
  if ((await refuseWithoutAddress(tx)) === on) return { changed: false, on };
  await tx.update(instanceSettings).set({ refuseWithoutAddress: on, updatedAt: new Date() }).where(eq(instanceSettings.id, "default"));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "company.address_rule_set", targetType: "company", targetId: "default", meta: { on } });
  return { changed: true, on };
}
