"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action";
import { STANDING_READ_REQUESTERS, type SuiteReadRequester } from "@codefox/shared/contracts/suite-graph.ts";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { revokeMcpKey } from "@/modules/mcp-keys/service";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";
import { StandingReadRefused, setStandingRead } from "@/modules/suite-read/standing";

/** Scoped by `ownerIdentityId`, so a posted id belonging to somebody else revokes nothing. */
export async function revokeOwnConnection(formData: FormData): Promise<void> {
  const identity = await getCurrentIdentity();
  if (!identity) redirect("/signin?next=/connections");
  const keyId = formData.get("keyId");
  if (typeof keyId === "string" && keyId) {
    await revokeMcpKey(db, {
      id: keyId,
      actorIdentityId: identity.identityId,
      ownerIdentityId: identity.identityId,
    });
  }
  redirect("/connections");
}

/**
 * Acts on the signed-in person and nobody else: no identity id is in the form, and an Owner has no way to set
 * it for anyone (`modules/suite-read/standing.ts`).
 */
export async function setStandingReadAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const identity = await getCurrentIdentity();
  if (!identity) return { ok: false, error: "Your session has ended. Sign in again to change this." };
  // The demo has one shared person: a visitor must not let routines read as them for the next one.
  if (isDemoVisitor(identity)) return { ok: false, error: DEMO_KEEPS_OFF };
  const requester = form.get("requester");
  if (typeof requester !== "string" || !(STANDING_READ_REQUESTERS as readonly string[]).includes(requester)) {
    return { ok: false, error: "That product never reads while you are away." };
  }
  const on = form.get("on") === "on";
  try {
    const changed = await setStandingRead(db, { identityId: identity.identityId, requester: requester as SuiteReadRequester, on, actorIdentityId: identity.identityId });
    revalidatePath("/connections");
    if (changed === "unchanged") return { ok: true, notice: on ? "Already on." : "Already off." };
    return {
      ok: true,
      notice: on
        ? "On. Its routines may now read as you while you are away. Each read is in your Activity."
        : "Off. Its routines stop reading as you while you are away, from their next run.",
    };
  } catch (error) {
    if (error instanceof StandingReadRefused) return { ok: false, error: error.message };
    throw error;
  }
}
