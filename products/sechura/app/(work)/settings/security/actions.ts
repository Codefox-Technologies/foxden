"use server";

import { revalidatePath } from "next/cache";
import { revokeApiKey } from "@/lib/auth/api-keys";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
export interface KeysState { error?: string; notice?: string; reauth?: boolean }

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function keysAction(_: KeysState, form: FormData): Promise<KeysState> {
  const actor = await requirePageActor("/settings/security");
  try {
    if (s(form, "do") !== "revoke") return { error: "Unknown action." };
    await withCommandTx((tx) => revokeApiKey(tx, actor, s(form, "id")));
    revalidatePath("/settings/security");
    return { notice: "Revoked. It stopped working immediately." };
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return { error: e.message, reauth: e.code === "reauth_required" };
  }
}
