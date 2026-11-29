import { and, eq } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { fileRefSchema } from "@codefox/shared/contracts/events.ts";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { calls } from "@/db/schema";

/**
 * A Cape call's audio, fetched from Cape when somebody presses play (stage 9). **Fennec never stores it.** The
 * `call.completed` event left a FileRef on the row; the bytes are fetched under Cape's rules (signed with the pair
 * secret, the origin pinned to `CAPE_ORIGIN`, the hash checked), and Cape logs the read naming Fennec and this user.
 * After `call.deleted` the ref is gone and this is not found.
 *
 * Keyed on the call row Fennec already has (its Cape interaction id, or its own call id), never on an object id: a
 * session must not be able to ask Cape for an object this CRM was never sent. `/api/calls/cape/<id>/recording` and the
 * `get_call_recording` MCP tool both call it.
 */
export async function capeRecording(
  db: DbOrTx,
  call: { interactionId: string } | { callId: string },
  requestedBy: string | null,
): Promise<
  | { ok: true; bytes: Uint8Array; contentType: string; fileName: string }
  | { ok: false; reason: "off" | "not_found" | "unavailable" }
> {
  if (!features.capeLink()) return { ok: false, reason: "off" };
  const [row] = await db
    .select({ payload: calls.payload, providerCallId: calls.providerCallId })
    .from(calls)
    .where(and(eq(calls.provider, "cape"), "callId" in call ? eq(calls.id, call.callId) : eq(calls.providerCallId, call.interactionId)))
    .limit(1);
  const parsed = fileRefSchema.safeParse((row?.payload as { recording?: unknown } | null)?.recording ?? null);
  if (!parsed.success) return { ok: false, reason: "not_found" };
  const ref = parsed.data;

  const result = await fetchFile({
    ref,
    app: "fennec",
    secret: env().CAPE_FENNEC_SECRET ?? null,
    origin: env().CAPE_ORIGIN ?? null,
    requestedBy,
  });
  if (!result.ok) {
    console.warn(`[cape] recording fetch for ${row?.providerCallId ?? "?"} refused: ${result.code}`);
    return { ok: false, reason: "unavailable" };
  }
  return { ok: true, bytes: new Uint8Array(result.bytes), contentType: result.contentType, fileName: ref.filename };
}
