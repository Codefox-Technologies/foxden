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
 * `startServerOp` checks the fields, starts the job and records who asked. The job may restart Admin itself,
 * so the answer is the job's id and the button follows it.
 */
export async function startServerOpAction(form: FormData): Promise<ServerOpStarted> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  const admin = gate.admin;
  return startServerOp(db, form, admin.identityId, (id) => appDisplayName(id as AppId));
}

/** Lookups only; nothing on the server changes. The products are the server's own list, the one the move uses. */
export async function checkDomainAction(domain: string): Promise<{ ok: true; check: DomainCheck } | { ok: false; error: string }> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  return checkDomainFor(domain);
}

export async function listInstallableAction(): Promise<{ ok: true; products: Installable[] } | { ok: false; error: string }> {
  const gate = await ownerGate();
  if (!gate.ok) return { ok: false, ...gate.refusal };
  return listInstallable();
}
