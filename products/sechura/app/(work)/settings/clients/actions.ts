"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { applyProposal, approveProposal, proposeChanges } from "@/lib/changesets/proposals";
import { addClientContact, inviteClientContact, setClientContactActive } from "@/lib/clients/contacts";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import { importFennecContacts, linkFennecCompany, unlinkFennecCompany } from "@/lib/fennec/link";
import { fieldKey } from "@/lib/ui/keys";
import { toUiError } from "@/lib/ui/run";

/**
 * An account is configuration, so every save is a change set and a machine channel can never make one.
 * Contacts are people: an admin changes them directly, recently signed in (lib/clients/contacts.ts decides).
 */
const KEY = /^[a-z][a-z0-9_]{0,62}$/;
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

function refusal(e: unknown, back: string): string {
  if (!isDomainError(e)) throw e;
  if (e.code === "reauth_required") return `/reauth?next=${encodeURIComponent(back)}`;
  const issues = (e.details?.issues as Array<{ message: string }> | undefined) ?? [];
  return `${back}${back.includes("?") ? "&" : "?"}error=${encodeURIComponent(issues[0]?.message ?? toUiError(e).error ?? "")}`;
}

type Refused = { error: string; reauth?: boolean };
function answer(e: unknown): Refused {
  if (!isDomainError(e)) throw e;
  const issues = (e.details?.issues as Array<{ message: string }> | undefined) ?? [];
  return { error: issues[0]?.message ?? toUiError(e).error ?? e.message, reauth: e.code === "reauth_required" };
}

async function changeSet(back: string, op: Record<string, unknown>): Promise<Refused> {
  const actor = await requirePageActor(back);
  let to = back;
  try {
    const p = await proposeChanges(actor, { operations: [op] });
    const approved = p.youCan.approve ? await approveProposal(actor, { proposalId: p.id, version: p.version, hash: p.hash }) : p;
    if (approved.youCan.apply) {
      await applyProposal(actor, { proposalId: p.id, version: p.version });
      to = `${back}${back.includes("?") ? "&" : "?"}saved=1`;
    } else {
      to = `${back}${back.includes("?") ? "&" : "?"}proposed=1`;
    }
  } catch (e) {
    return answer(e);
  }
  revalidatePath("/settings/clients", "layout");
  redirect(to);
}

export async function createClientAccountAction(form: FormData): Promise<Refused> {
  // Left blank, the key is made from the name, as a team's is.
  const key = field(form, "key") || fieldKey(field(form, "name"), []);
  if (!KEY.test(key)) return { error: "A key starts with a letter and uses a to z, 0 to 9 and _." };
  return changeSet("/settings/clients", { op: "create_client_account", key, name: field(form, "name") });
}

export async function archiveClientAccountAction(form: FormData): Promise<Refused> {
  const key = field(form, "key");
  if (!KEY.test(key)) redirect("/settings/clients");
  return changeSet(`/settings/clients/${key}`, { op: form.get("restore") ? "restore_client_account" : "archive_client_account", key });
}

async function contactStep(key: string, fn: (actor: Awaited<ReturnType<typeof requirePageActor>>) => Promise<unknown>, done: string): Promise<never> {
  const back = `/settings/clients/${KEY.test(key) ? key : ""}`;
  const actor = await requirePageActor(back);
  let to = `${back}?${done}=1`;
  try {
    await fn(actor);
  } catch (e) {
    to = refusal(e, back);
  }
  revalidatePath(back);
  redirect(to);
}

export async function addContactAction(form: FormData): Promise<Refused> {
  const key = field(form, "key");
  const actor = await requirePageActor(`/settings/clients/${KEY.test(key) ? key : ""}`);
  try {
    await withCommandTx((tx) => addClientContact(tx, actor, { account: key, name: field(form, "name"), email: field(form, "email") }));
  } catch (e) { return answer(e); }
  revalidatePath(`/settings/clients/${key}`);
  redirect(`/settings/clients/${key}?added=1`);
}

export async function setContactActiveAction(form: FormData): Promise<void> {
  const key = field(form, "key");
  const active = form.get("active") === "on";
  await contactStep(key, (actor) => withCommandTx((tx) => setClientContactActive(tx, actor, { principalId: field(form, "id"), active })), active ? "reactivated" : "deactivated");
}

export async function inviteContactAction(form: FormData): Promise<void> {
  const key = field(form, "key");
  await contactStep(key, (actor) => inviteClientContact(actor, { principalId: field(form, "id") }), "invited");
}

export async function linkCompanyAction(form: FormData): Promise<void> {
  const key = field(form, "key");
  await contactStep(key, (actor) => linkFennecCompany(actor, { account: key, companyId: field(form, "company") }), "linked");
}

export async function unlinkCompanyAction(form: FormData): Promise<void> {
  const key = field(form, "key");
  await contactStep(key, (actor) => withCommandTx((tx) => unlinkFennecCompany(tx, actor, { account: key })), "unlinked");
}

export async function importContactsAction(form: FormData): Promise<void> {
  const key = field(form, "key");
  const back = `/settings/clients/${KEY.test(key) ? key : ""}`;
  const actor = await requirePageActor(back);
  let to: string;
  try {
    const r = await importFennecContacts(actor, { account: key, contactIds: form.getAll("contact").map(String) });
    to = `${back}?brought=${r.added}&left=${r.skipped}`;
  } catch (e) {
    to = refusal(e, back);
  }
  revalidatePath(back);
  redirect(to);
}
