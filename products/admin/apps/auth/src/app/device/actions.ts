"use server";

import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { approve, deny, normalizeUserCode } from "@/modules/device/service";

/**
 * `getCurrentIdentity()` is read again **inside each action**: a server action is a public endpoint. That
 * identity is also written as the approver. Deliberately NOT `requireAdmin`: anybody with a suite account may
 * sign a CLI in.
 */

async function decide(formData: FormData, decision: "approve" | "deny"): Promise<never> {
  const identity = await getCurrentIdentity();
  const raw = String(formData.get("user_code") ?? "");
  const code = normalizeUserCode(raw);

  if (!identity) redirect(`/signin?next=${encodeURIComponent("/device")}`);
  if (!code) redirect("/device?done=unusable");

  const ok =
    decision === "approve" ? await approve(db, code, identity.identityId) : await deny(db, code);

  // The code expired or somebody already decided it: "no longer usable" either way, not an error page.
  redirect(ok ? `/device?done=${decision}d` : "/device?done=unusable");
}

export async function approveDevice(formData: FormData): Promise<void> {
  await decide(formData, "approve");
}

export async function denyDevice(formData: FormData): Promise<void> {
  await decide(formData, "deny");
}
