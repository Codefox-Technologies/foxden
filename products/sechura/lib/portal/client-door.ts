import { sql } from "drizzle-orm";
import { suiteLink } from "@codefox/shared/env/suite.ts";
import { filesLinkPurpose } from "@codefox/shared/storage/library-apps.ts";
import { DOOR_HOLDS_MAX, type DoorEnded, type DoorHolds, type DoorHoldsAnswer, type DoorOpen, type DoorOpenAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import type { Id } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { issuePortalLink, portalLinkUrl } from "./auth/magic-link";
import { canonicalPortalOrigin } from "./auth/request";
import { withNext } from "./auth/routes";
import { portalSettings } from "./auth/settings";
import type { PortalActor } from "./contract";
import { isPortalId, portalApprovals, portalShell } from "./views";

/**
 * What a client's person finds of their projects at the client door Library keeps, and the way into them. Library has
 * seen a code reach the address. They see what the portal shows them and nothing more: only somebody already a contact
 * here, active, of a live account linked to a client they are let in for, and only while the portal is on.
 */

/** The one secret Library and this app share: the one its files are kept there with. */
export const libraryDoorSecret = (): string | null => suiteLink(filesLinkPurpose("sechura"), "sechura", process.env, "library")?.secret ?? null;

async function contactsAt(tx: Tx, email: string, companyIds: string[]): Promise<PortalActor[]> {
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws || !(await portalSettings(tx, ws.id)).enabled) return [];
  const r = await rows<{ id: Id; name: string; email: string; account: Id }>(tx, sql`
    SELECT p.id, p.name, p.email, a.id AS account FROM principal p JOIN client_account a ON a.id = p.client_account_id
    WHERE p.workspace_id = ${ws.id} AND p.kind = 'client' AND p.email = ${email} AND p.deactivated_at IS NULL AND a.archived_at IS NULL
      AND a.fennec_company_id IN (${sql.join(companyIds.map((c) => sql`${c}`), sql`, `)})
    ORDER BY lower(a.name), a.id`);
  return r.map((p) => ({ kind: "portal", workspaceId: ws.id, principalId: p.id, clientAccountId: p.account, name: p.name, email: p.email, sessionId: null }));
}

export async function heldForClient(ask: DoorHolds): Promise<DoorHoldsAnswer> {
  const actors = await withReadSnapshot((tx) => contactsAt(tx, ask.email, ask.companyIds));
  const out: DoorHoldsAnswer = { waiting: [], shared: [] };
  for (const actor of actors) {
    const [{ boards }, { awaiting }] = await Promise.all([portalShell(actor), portalApprovals(actor)]);
    out.waiting.push(...awaiting.map((a) => ({ id: a.recordId, title: (a.title || a.displayId).slice(0, 500), detail: a.boardName.slice(0, 300), act: "approve" as const })));
    out.shared.push(...boards.map((b) => {
      const open = b.mix.filter((s) => s.category === "open" || s.category === "waiting").reduce((n, s) => n + s.n, 0);
      return { id: b.id, title: b.name.slice(0, 500), detail: b.mix.length ? (open ? `${open} open` : "Nothing open") : null };
    }));
  }
  return { waiting: out.waiting.slice(0, DOOR_HOLDS_MAX), shared: out.shared.slice(0, DOOR_HOLDS_MAX) };
}

/** A sign-in link for the portal, good once and for two minutes, at the thing they pressed. The portal's own page confirms it. */
export async function openForClient(ask: DoorOpen): Promise<DoorOpenAnswer> {
  const { what } = ask;
  if (what === "new" || !isPortalId(ask.id)) return { state: "gone" };
  const held = await heldForClient(ask);
  if (!held[what].some((h) => h.id === ask.id)) return { state: "gone" };
  return withCommandTx(async (tx) => {
    const [actor] = await contactsAt(tx, ask.email, ask.companyIds);
    if (!actor || !(await portalSettings(tx, actor.workspaceId, { lock: true })).enabled) return { state: "gone" };
    const origin = await canonicalPortalOrigin(tx, actor.workspaceId);
    const token = await issuePortalLink(tx, { workspaceId: actor.workspaceId, email: actor.email, kind: "door", hostId: origin.hostId });
    return { state: "open", url: withNext(portalLinkUrl(origin, token), ask.what === "waiting" ? `/portal/r/${ask.id}` : `/portal/b/${ask.id}`) };
  });
}

/** Shut out in Customers: their place at that client's account ends here too, signed in or not. */
export async function endedAtDoor({ email, companyId }: DoorEnded): Promise<{ ended: number }> {
  return withCommandTx(async (tx) => {
    const gone = await rows<{ id: Id }>(tx, sql`
      UPDATE principal p SET deactivated_at = now() FROM client_account a
      WHERE a.id = p.client_account_id AND a.fennec_company_id = ${companyId} AND p.kind = 'client' AND p.email = ${email} AND p.deactivated_at IS NULL
      RETURNING p.id`);
    for (const { id } of gone) await tx.execute(sql`DELETE FROM portal_session WHERE principal_id = ${id}`);
    return { ended: gone.length };
  });
}
