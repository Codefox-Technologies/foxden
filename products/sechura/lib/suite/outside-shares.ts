import { sql } from "drizzle-orm";
import type { OutsideShare, OutsideShareOutcome, OutsideSharesRead, OutsideShareStop } from "@codefox/shared/contracts/outside-shares.ts";
import { actorFromPrincipal, loadSystemPrincipal, principalRowFrom, type Actor } from "@/lib/access/actor";
import { recordSecurityEvent } from "@/lib/audit/security";
import { setClientContactActive } from "@/lib/clients/contacts";
import { isDomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { portalOpen } from "@/lib/portal/auth/settings";
import { listPublicLinks, revokePublicLink } from "@/lib/public/links";
import { listFormLinks, revokeFormLink } from "@/lib/ui/forms";

/** Read and stopped by the same commands as Settings, so a private board's link has no name. */

/** Their own account when they have one, else System's. Admin checked they are an Owner. */
async function ownerActor(tx: Tx, email?: string): Promise<Actor | null> {
  const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
  if (!ws) return null;
  const mine = email ? await one<Record<string, unknown>>(tx, sql`
    SELECT * FROM principal WHERE workspace_id = ${ws.id} AND kind = 'member' AND lower(email) = ${email} AND deactivated_at IS NULL`) : undefined;
  const p = mine ? principalRowFrom(mine) : await loadSystemPrincipal(tx, ws.id);
  return actorFromPrincipal({ ...p, kind: "member", role: "admin" }, [], { channel: "ui", recentAuth: true });
}

export function readOutsideShares(limit: number): Promise<OutsideSharesRead> {
  return withReadSnapshot(async (tx) => {
    const actor = await ownerActor(tx);
    if (!actor) return { entries: [], total: 0 };
    const named = (x: { board: { key: string; name: string } | null; view: string | null }) => ({
      title: x.board ? `${x.board.name} · ${x.view}`.slice(0, 300) : null, manage: x.board ? `/b/${x.board.key}` : "/settings/sharing", people: null,
    });
    const views = (await listPublicLinks(tx, actor)).filter((l) => l.state === "live").map((l): OutsideShare => ({
      id: l.id, kind: "board_link", ...named(l), sharedBy: l.createdBy.slice(0, 320), since: l.createdAt, until: l.expiresAt, lastOpenedAt: l.lastAccessAt,
    }));
    const forms = (await listFormLinks(tx, actor)).filter((l) => !l.closed).map((l): OutsideShare => ({
      id: l.id, kind: "public_form", ...named(l), sharedBy: l.createdBy.slice(0, 320), since: l.createdAt, until: null, lastOpenedAt: l.lastOpenedAt,
    }));
    const clients = !(await portalOpen(tx, actor.principal.workspaceId)) ? [] : await rows<{ id: Id; name: string; account: string; key: string; since: unknown }>(tx, sql`
      SELECT p.id, p.name, a.name AS account, a.key, p.created_at AS since FROM principal p JOIN client_account a ON a.id = p.client_account_id
      WHERE p.workspace_id = ${actor.principal.workspaceId} AND p.kind = 'client' AND p.deactivated_at IS NULL AND a.archived_at IS NULL`);
    const entries = [...views, ...forms, ...clients.map((c): OutsideShare => ({
      id: c.id, kind: "client_portal", title: `${c.name}, ${c.account}`.slice(0, 300), sharedBy: null, people: 1,
      since: toDate(c.since)!.toISOString(), until: null, manage: `/settings/clients/${encodeURIComponent(c.key)}`,
    }))].sort((a, b) => (a.since! < b.since! ? 1 : -1));
    return { entries: entries.slice(0, limit), total: entries.length };
  });
}

export async function stopOutsideShare(stop: OutsideShareStop): Promise<OutsideShareOutcome> {
  if (!isUuid(stop.id)) return "already";
  try {
    return await withCommandTx(async (tx) => {
      const actor = await ownerActor(tx, stop.by.email);
      if (!actor) return "already";
      if (stop.kind === "board_link") await revokePublicLink(tx, actor, { linkId: stop.id });
      else if (stop.kind === "public_form") await revokeFormLink(tx, actor, { linkId: stop.id });
      else if (stop.kind === "client_portal") {
        const open = await one(tx, sql`SELECT 1 FROM principal WHERE id = ${stop.id} AND kind = 'client' AND deactivated_at IS NULL FOR UPDATE`);
        if (!open) return "already";
        await setClientContactActive(tx, actor, { principalId: stop.id, active: false });
        await recordSecurityEvent(tx, { kind: "principal.deactivated", actor, subjectId: stop.id, detail: { from: "admin" } });
      } else return "refused";
      return "stopped";
    });
  } catch (e) {
    if (isDomainError(e) && e.code === "not_found") return "already";
    throw e;
  }
}
