"use server";

import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { revokeMcpKey } from "@/modules/mcp-keys/service";

/**
 * Revoke one of the signed-in identity's own MCP keys. Scoped to the owner by
 * `revokeMcpKey`'s `ownerIdentityId`, so a hand-posted id belonging to
 * somebody else revokes nothing.
 */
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
