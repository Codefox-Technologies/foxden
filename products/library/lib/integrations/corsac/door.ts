/**
 * Library's door to Corsac (phase 4, rooms by reference), on
 * `@codefox/shared/contracts/library-corsac.ts`: may this room's visitor have that signed document now? Corsac decides,
 * never Library. It is a pair, as Fennec's lookups are: one POST to Corsac's `CORSAC_LIBRARY_PATH`, signed over the
 * exact bytes with `LIBRARY_CORSAC_SECRET` (`corsacDoor()`), never the organisation's service identity's key, whose
 * download is owner-only.
 *
 * The answer is the outsider-delivery contract's, read with `readOutsiderDeliveryAnswer`: anything that does not parse,
 * and an allow already past its time, is a deny. A door not set up is `not_configured`; one that does not answer within
 * `LIBRARY_SUITE_TIMEOUT_MS`, or answers with an error, is `unavailable`. An allow's URL is a short grant on Corsac's
 * files route: a bearer credential, which Library's server uses at once and never keeps.
 */
import { buildLibraryToCorsac, CORSAC_LIBRARY_PATH, signLibraryToCorsac } from "@codefox/shared/contracts/library-corsac.ts";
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
  const body = JSON.stringify(buildLibraryToCorsac({ orgId: input.organisationId, id: newId("lku"), delivery }));
  const signals = [AbortSignal.timeout(opts.timeoutMs ?? suiteLimits().timeoutMs), ...(opts.signal ? [opts.signal] : [])];
  let res: Response;
  try {
    res = await fetch(`${door.origin}${CORSAC_LIBRARY_PATH}`, {
      method: "POST",
      headers: signLibraryToCorsac(body, door.secret),
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any(signals),
    });
  } catch {
    // Never the error itself: it can carry the URL it failed on.
    return denyOutsider("unavailable");
  }
  const answer = await res.json().catch(() => undefined);
  // A refusal of the message itself is `{ error: <code> }` (CORSAC_LIBRARY_ERRORS): only "not set up" means more than "no".
  if (!res.ok) return denyOutsider((answer as { error?: unknown } | undefined)?.error === "not_configured" ? "not_configured" : "unavailable");
  return readOutsiderDeliveryAnswer(answer);
}
