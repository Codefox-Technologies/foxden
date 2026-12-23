"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import { addPortalHost, removePortalHost, verifyPortalHost } from "@/lib/portal/auth/hosts";
import { setPortalBranding, setPortalEnabled, setPortalLogo, setPortalPasswordAllowed, setPortalPublicBrand, setPortalWords } from "@/lib/portal/auth/settings";
import { toUiError } from "@/lib/ui/run";

/**
 * Each change is an admin's, in the app, recently signed in (lib/portal/auth decides); none is reachable from
 * a machine channel.
 */
const BACK = "/settings/portal";

type Refused = { error: string; reauth?: boolean };
async function step(fn: (actor: Awaited<ReturnType<typeof requirePageActor>>) => Promise<string | void>): Promise<Refused> {
  const actor = await requirePageActor(BACK);
  let to: string;
  try {
    to = `${BACK}?${(await fn(actor)) ?? "saved=1"}`;
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return { error: toUiError(e).error ?? "That didn't work. Please try again.", reauth: e.code === "reauth_required" };
  }
  revalidatePath(BACK);
  redirect(to);
}

export async function setPortalEnabledAction(form: FormData): Promise<Refused> {
  const on = form.get("enabled") === "on";
  return step(async (actor) => {
    const r = await withCommandTx((tx) => setPortalEnabled(tx, actor, on));
    return on ? "saved=on" : `saved=off&ended=${r.endedSessions}`;
  });
}

export async function setPortalPasswordsAction(form: FormData): Promise<Refused> {
  const on = form.get("allowed") === "on";
  return step((actor) => withCommandTx((tx) => setPortalPasswordAllowed(tx, actor, on)).then(() => undefined));
}

export async function setPortalBrandingAction(form: FormData): Promise<Refused> {
  return step((actor) => withCommandTx((tx) => setPortalBranding(tx, actor, {
    displayName: String(form.get("displayName") ?? ""), accent: String(form.get("accent") ?? ""),
  })).then(() => "saved=branding"));
}

export async function setPortalPublicBrandAction(form: FormData): Promise<Refused> {
  const on = form.get("publicBrand") === "on";
  return step((actor) => withCommandTx((tx) => setPortalPublicBrand(tx, actor, on)).then(() => undefined));
}

export async function setPortalWordsAction(form: FormData): Promise<Refused> {
  return step((actor) => withCommandTx((tx) => setPortalWords(tx, actor, {
    portal: String(form.get("portal") ?? ""), invite: String(form.get("invite") ?? ""), signoff: String(form.get("signoff") ?? ""),
  })).then(() => "saved=words"));
}

export async function setPortalLogoAction(form: FormData): Promise<Refused> {
  const file = form.get("logo");
  const remove = form.get("remove") === "1";
  return step(async (actor) => {
    const bytes = !remove && file instanceof File && file.size > 0 ? new Uint8Array(await file.arrayBuffer()) : null;
    if (!remove && !bytes) return "error=" + encodeURIComponent("Choose a PNG, JPEG or WebP image.") + "&at=branding";
    await withCommandTx((tx) => setPortalLogo(tx, actor, bytes));
  });
}

export async function addPortalHostAction(form: FormData): Promise<Refused> {
  return step((actor) => withCommandTx((tx) => addPortalHost(tx, actor, String(form.get("host") ?? ""))).then(() => "added=1"));
}

export async function verifyPortalHostAction(form: FormData): Promise<Refused> {
  return step(async (actor) => {
    const h = await verifyPortalHost(actor, String(form.get("id") ?? ""));
    return h.verifiedAt ? "verified=1" : `error=${encodeURIComponent(h.lastError ?? "Not verified yet.")}&at=domains`;
  });
}

export async function removePortalHostAction(form: FormData): Promise<Refused> {
  return step((actor) => withCommandTx((tx) => removePortalHost(tx, actor, String(form.get("id") ?? ""))).then(() => "removed=1"));
}
