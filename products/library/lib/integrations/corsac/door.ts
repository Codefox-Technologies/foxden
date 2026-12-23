/**
 * Library's door to Corsac (phase 4, rooms by reference), on
 * `@codefox/shared/contracts/library-corsac.ts`: may this room's visitor have that signed document now? Corsac decides,
 * never Library. It is a pair, as Fennec's lookups are: one message to Corsac's suite door, `delivery.decide`, signed
 * with `LIBRARY_CORSAC_SECRET` (`corsacDoor()`), never the organisation's service identity's key, whose
 * download is owner-only.
 *
 * The answer is the outsider-delivery contract's, read with `readOutsiderDeliveryAnswer`: anything that does not parse,
 * and an allow already past its time, is a deny. A door not set up is `not_configured`; one that does not answer within
 * `LIBRARY_SUITE_TIMEOUT_MS`, or answers with an error, is `unavailable`. An allow's URL is a short grant on Corsac's
 * files route: a bearer credential, which Library's server uses at once and never keeps.
 */
import { buildLibraryToCorsac } from "@codefox/shared/contracts/library-corsac.ts";
import { deliveryDecide } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { buildOutsiderDeliveryRequest, denyOutsider, readOutsiderDeliveryAnswer, type OutsiderDeliveryAnswer } from "@codefox/shared/contracts/outsider-delivery.ts";
import { corsacDoor, suiteLimits } from "@/lib/config/env";
import { newId } from "@/lib/ids";

export interface DoorOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export async function askSignedDocumentView(
  input: { organisationId: string; documentId: string; sha256: string; outsider: { email: string; verified: boolean }; room: { id: string; name: string } },
  opts: DoorOptions = {},
): Promise<OutsiderDeliveryAnswer> {
  const door = corsacDoor();
  if (!door) return denyOutsider("not_configured");
  let delivery;
  try {
    delivery = buildOutsiderDeliveryRequest({
      purpose: "view",
      item: { app: "corsac", type: "signed-document", documentId: input.documentId, sha256: input.sha256 },
      outsider: input.outsider,
      room: input.room,
    });
  } catch {
    return denyOutsider("unreadable");
  }
  const r = await askPeer(deliveryDecide, buildLibraryToCorsac({ orgId: input.organisationId, id: newId("lku"), delivery }), {
    from: "library", to: "corsac", peer: door, timeoutMs: opts.timeoutMs ?? suiteLimits().timeoutMs, signal: opts.signal });
  // Never the error itself: it can carry the URL it failed on.
  if (!r.ok && (r.why === "timeout" || r.why === "network")) return denyOutsider("unavailable");
  // A refusal of the message itself is `{ error: <code> }` (CORSAC_LIBRARY_ERRORS): only "not set up" means more than "no".
  if (!r.ok && r.why === "status") return denyOutsider((r.body as { error?: unknown } | undefined)?.error === "not_configured" ? "not_configured" : "unavailable");
  const answer = r.ok ? r.data : undefined;
  return readOutsiderDeliveryAnswer(answer);
}
