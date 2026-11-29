"use server";

import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { approve, deny, normalizeUserCode } from "@/modules/device/service";

/**
 * The two decisions on `/device`.
 *
 * `getCurrentIdentity()` is re-read **inside each action**, never taken from
 * the page that rendered the button: a server action is a public endpoint, and
 * hiding a button changes nothing about who can post to it. The identity read
 * here is also the one written as the approver.
 *
 * Deliberately NOT `requireAdmin`. Signing a CLI in is something any identity
 * with a suite account does; `management` is for administering other people.
 */

async function decide(formData: FormData, decision: "approve" | "deny"): Promise<never> {
  const identity = await getCurrentIdentity();
  const raw = String(formData.get("user_code") ?? "");
  const code = normalizeUserCode(raw);

  if (!identity) redirect(`/signin?next=${encodeURIComponent("/device")}`);
  if (!code) redirect("/device?done=unusable");

  const ok =
    decision === "approve" ? await approve(db, code, identity.identityId) : await deny(db, code);

  // A failed approval is not an error page: the code expired, or somebody
  // already decided it. Both are "this is no longer usable", which is what the
  // operator needs to know either way.
  redirect(ok ? `/device?done=${decision}d` : "/device?done=unusable");
}

export async function approveDevice(formData: FormData): Promise<void> {
  await decide(formData, "approve");
}

export async function denyDevice(formData: FormData): Promise<void> {
  await decide(formData, "deny");
}
