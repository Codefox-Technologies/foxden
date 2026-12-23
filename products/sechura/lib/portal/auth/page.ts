import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { readWeekStart } from "@/lib/core/workspace/settings";
import { isDomainError } from "@/lib/core/errors";
import { one, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import type { PortalActor } from "../contract";
import { currentPortalActorFromRequest, currentPortalOrigin } from "./current";
import { clearPortalPassword, hasPortalPassword, setPortalPassword } from "./password";
import type { PortalOrigin } from "./request";
import { workspaceBrand } from "@/lib/in-admin";
import { portalFirmName, portalLogo, portalSettings, type PortalSettings } from "./settings";
import { accentTokens, portalLook, type PortalLook } from "./brand";

/**
 * The portal's pages read records only through withPortalRead (lib/portal/views.ts). A portal page reaches
 * the database only through lib/portal/auth, lib/portal/read and lib/portal/actions.
 */
export function portalWeekStart(actor: PortalActor) {
  return withReadSnapshot((tx) => readWeekStart(tx, actor.workspaceId));
}

/** `look`: the portal's own accent and logo over the company's. */
export interface PortalBrand { origin: PortalOrigin; settings: PortalSettings; firm: string; look: PortalLook }

/** Null on an unknown host or while the portal is off. */
export async function currentPortalBrand(): Promise<PortalBrand | null> {
  const origin = await currentPortalOrigin();
  if (!origin) return null;
  const brand = await withReadSnapshot(async (tx) => {
    const settings = await portalSettings(tx, origin.workspaceId);
    return { settings, firm: await portalFirmName(tx, origin.workspaceId, settings), look: portalLook(settings, workspaceBrand()) };
  });
  return brand.settings.enabled ? { origin, ...brand } : null;
}

export async function currentPortalContact(): Promise<{ actor: PortalActor; accountName: string } | null> {
  const actor = await currentPortalActorFromRequest();
  if (!actor) return null;
  const a = await withReadSnapshot((tx) => one<{ name: string }>(tx, sql`
    SELECT name FROM client_account WHERE id = ${actor.clientAccountId} AND workspace_id = ${actor.workspaceId}`));
  return { actor, accountName: a?.name ?? "" };
}

export async function contactHasPassword(principalId: Id): Promise<boolean> {
  return withReadSnapshot((tx) => hasPortalPassword(tx, principalId));
}

// Every file under app/(portal) reaches the database only through lib/portal/auth, read or actions.

/** Only when an admin has turned that on. Null while off: the page wears the product's own look. */
export interface PublicBrand { firm: string; accent: ReturnType<typeof accentTokens> | null; logoUrl: string | null }
export async function publicBrandFor(workspaceId: Id | null | undefined): Promise<PublicBrand | null> {
  if (!workspaceId) return null;
  return withReadSnapshot(async (tx) => {
    const settings = await portalSettings(tx, workspaceId);
    if (!settings.publicBrand) return null;
    const look = portalLook(settings, workspaceBrand());
    return { firm: await portalFirmName(tx, workspaceId, settings), accent: look.accent ? accentTokens(look.accent) : null, logoUrl: look.logoUrl };
  });
}

export async function firmNameFor(workspaceId: Id, settings?: PortalSettings): Promise<string> {
  return withReadSnapshot((tx) => portalFirmName(tx, workspaceId, settings));
}

/** By its content hash, or null. */
export async function logoByHash(sha256: string): Promise<{ bytes: Buffer; type: string } | null> {
  return withReadSnapshot((tx) => portalLogo(tx, sha256));
}

export async function setOwnPortalPassword(actor: PortalActor, password: string): Promise<void> {
  await withCommandTx((tx) => setPortalPassword(tx, actor, password));
}
export async function clearOwnPortalPassword(actor: PortalActor): Promise<void> {
  await withCommandTx((tx) => clearPortalPassword(tx, actor));
}

/** Its code and details; null for anything else (rethrown). */
export function portalRefusal(e: unknown): { code: string; details?: Record<string, unknown> } | null {
  return isDomainError(e) ? { code: e.code, details: e.details } : null;
}

export { clientIp, requestMeta } from "@/lib/auth/cookies";
