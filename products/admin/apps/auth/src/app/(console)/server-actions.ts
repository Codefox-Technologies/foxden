"use server";

import type { AppId } from "@codefox/shared/contracts/events.ts";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { ownerGate } from "@/lib/action-guard";
import type { Installable } from "@/modules/server-control/readers";
import type { DomainCheck } from "@/modules/server-control/dns";
import { checkDomainFor, listInstallable, startServerOp, type ServerOpStarted } from "@/modules/server-control/start";

export type { ServerOpStarted };

/**
 * An Owner asks the server to do one thing (save a shared setting, back up, update, restart): what `foxden` does on
 * the box, started from the console (`modules/server-control/client.ts`). The form names the operation and its
 * fields; `startServerOp` checks them, starts the job and records who asked. The job runs on the server and may
 * restart Admin itself, so the answer is the job's id and the button that asked follows it (`components/server-op.tsx`).
 */
export async function startServerOpAction(form: FormData): Promise<ServerOpStarted> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  const admin = gate.admin;
  return startServerOp(db, form, admin.identityId, (id) => appDisplayName(id as AppId));
}

/**
 * Before moving to a domain: whether the one wildcard record is in place and each product's new name points at this server. Lookups only; nothing
 * on the server changes. The products are the ones the server says it has, so the list is the one the move uses.
 */
export async function checkDomainAction(domain: string): Promise<{ ok: true; check: DomainCheck } | { ok: false; error: string }> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  return checkDomainFor(domain);
}

/** What could be added to this server, and whether each would fit: asked when the Add a product dialog opens. */
export async function listInstallableAction(): Promise<{ ok: true; products: Installable[] } | { ok: false; error: string }> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  return listInstallable();
}
