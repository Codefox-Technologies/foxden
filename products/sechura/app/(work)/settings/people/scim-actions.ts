"use server";

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx } from "@/lib/db/tx";
import { reactivateMember } from "@/lib/scim/admin";
import { mintScimToken, revokeScimToken } from "@/lib/scim/tokens";

/**
 * Tokens are credentials: each action needs an admin in the app with a recent sign-in, checked in lib/scim. A
 * minted token comes back only in the state of the action that minted it, once.
 */
export interface ScimState { error?: string; notice?: string; secret?: string; reauth?: boolean }

const PATH = "/settings/people";
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function scimAction(_: ScimState, form: FormData): Promise<ScimState> {
  const actor = await requirePageActor(PATH);
  try {
    const out = await withCommandTx(async (tx): Promise<ScimState> => {
      switch (s(form, "do")) {
        case "mint": {
          const r = await mintScimToken(tx, actor, { label: s(form, "label") });
          return { notice: "Token created. Paste it into your identity provider as the secret token.", secret: r.token };
        }
        case "revoke":
          await revokeScimToken(tx, actor, s(form, "id"));
          return { notice: "Revoked. The identity provider's next call with it is refused." };
        case "reactivate":
          await reactivateMember(tx, actor, s(form, "id"));
          return { notice: "Reactivated. They can sign in again." };
        default:
          return { error: "That can't be done here." };
      }
    });
    revalidatePath(PATH);
    return out;
  } catch (e) {
    if (!isDomainError(e)) throw e;
    if (e.code === "reauth_required") return { error: "Confirm it's you first, then try again.", reauth: true };
    return { error: e.message };
  }
}
