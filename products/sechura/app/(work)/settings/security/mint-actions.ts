"use server";

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth/page";
import { mintApiKey } from "@/lib/auth/api-keys";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";

/** A key minted here is shown once, in this action's answer, never in a URL or a log. */
export interface MintState { error?: string; reauth?: boolean; key?: string; keyId?: string; label?: string }

/** The key carries the person's own authority. `mintApiKey` demands the `ui` channel and a recent sign-in. */
export async function mintKeyAction(_: MintState, form: FormData): Promise<MintState> {
  const actor = await requirePageActor("/settings/security");
  const label = String(form.get("label") ?? "").trim() || "API client";
  const scope = form.get("scope") === "read" ? "read" : "readwrite";
  try {
    const minted = await withCommandTx((tx) => mintApiKey(tx, actor, { label, scope }));
    revalidatePath("/settings/security");
    return { keyId: minted.id, key: minted.key, label };
  } catch (e) {
    if (isDomainError(e)) return { error: e.message, reauth: e.code === "reauth_required" };
    throw e;
  }
}
