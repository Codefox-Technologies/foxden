"use server";

import type { ActionState } from "@codefox/shared/http/action";
import { ownerGate } from "@/lib/action-guard";
import { find, type RefusedAddress } from "@/modules/do-not-contact/gather";
import { doNotContactLook } from "@/modules/do-not-contact/service";

const MOST = 50;

export type FindState = ActionState<{ asked?: string; found?: RefusedAddress[]; more?: boolean }>;

/** A posted form and not a query, so no address is ever in a URL. */
export async function findRefusalsAction(_: FindState, form: FormData): Promise<FindState> {
  const gate = await ownerGate({ demoMayUse: true });
  if (!gate.ok) return gate.refusal;
  const words = form.get("address");
  if (typeof words !== "string" || words.trim().length < 3) return { error: "Type at least three characters of an email address or a number." };
  const found = find((await doNotContactLook()).addresses, words);
  return { ok: true, asked: words.trim(), found: found.slice(0, MOST), more: found.length > MOST };
}
