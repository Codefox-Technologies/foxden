import { fetchFile, type FetchFileResult } from "@codefox/shared/contracts/files.ts";
import { fileRefSchema } from "@codefox/shared/contracts/events.ts";
import { eq } from "drizzle-orm";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { corsacDocumentUrl } from "@/modules/integrations/corsac/client";

/**
 * Fetch a file that lives in Corsac Sign.
 *
 * **Fennec never stores the bytes.** A `document.completed` event brings a
 * {@link FileRef} — where the sealed PDF lives, what it hashes to — and it is
 * kept on the activity as a reference. The bytes are pulled on demand, when a
 * human actually opens the document, and streamed straight through.
 *
 * Three consequences, all deliberate:
 *
 *  - **The access decision stays with the owner.** Corsac answers "may Fennec
 *    read this org's file", using its own data. Fennec answers "may this human
 *    see this deal" — which it already did to render the page. Neither product
 *    re-implements the other's rules.
 *  - **No shared storage.** Corsac keeps write-once objects on its own disk;
 *    this side never learns that, and there is no bucket or credential between
 *    them beyond the one secret the pair already shares for events.
 *  - **A ref that points anywhere else is refused.** `fetchFile` pins the URL to
 *    `CORSAC_ORIGIN` and never follows a redirect, so a bad `href` is a refusal
 *    rather than a request this server makes on somebody else's behalf.
 *  - **A stale ref fails loudly.** The bytes must hash to `ref.sha256` or the
 *    fetch refuses — so a swapped or truncated answer can never be rendered
 *    beside a signed contract as if it were the contract.
 */
export type FileRef = ReturnType<typeof fileRefSchema.parse>;

export async function fetchCorsacFile(
  ref: FileRef,
  requestedBy: string | null,
): Promise<FetchFileResult> {
  return fetchFile({
    ref,
    app: "fennec",
    // The same secret the pair uses for events, in the reverse direction.
    secret: env().CORSAC_WEBHOOK_SECRET ?? null,
    // The origin pin. `href` arrives on an inbound webhook payload, and
    // fetching it unchecked would let a misconfigured — or compromised — peer
    // point this server at any host on the internet or inside the VPC. Unset
    // means the fetch is off, not that the pin is skipped.
    origin: env().CORSAC_ORIGIN ?? null,
    requestedBy,
  });
}

/**
 * The sealed ref on an activity's payload, or `null`.
 *
 * One answer for "no such activity", "not a signed document" and "the seal had
 * not landed when the event was sent" — the caller learns nothing about which,
 * and none of the three is actionable differently. Parsed rather than cast:
 * the payload is jsonb written by an inbound webhook, so its shape is a claim
 * until the schema agrees.
 */
export function sealedRefOf(payload: unknown): FileRef | null {
  const sealed = (payload as { sealed?: unknown } | null)?.sealed ?? null;
  const parsed = fileRefSchema.safeParse(sealed);
  return parsed.success ? parsed.data : null;
}

/**
 * The signed PDF on one timeline entry, as `/api/documents/<activityId>` serves it and the
 * `download_signed_document` MCP tool returns it. No `server-only` here: the MCP server runs this module under plain
 * Node; the secret it reads is the server's environment either way. When Corsac refuses, `inCorsac` is where the
 * document opens in Corsac itself, if the entry names it.
 */
export async function corsacFileForActivity(
  db: DbOrTx,
  activityId: string,
  requestedBy: string | null,
): Promise<
  | { ok: true; bytes: Uint8Array; contentType: string; fileName: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "unavailable"; inCorsac: string | null }
> {
  if (!features.corsacFiles()) return { ok: false, reason: "not_found" };
  const row = (
    await db
      .select({ payload: activities.payload, title: activities.title })
      .from(activities)
      .where(eq(activities.id, activityId))
      .limit(1)
  )[0];
  const ref = sealedRefOf(row?.payload);
  if (!ref) return { ok: false, reason: "not_found" };
  const result = await fetchCorsacFile(ref, requestedBy);
  if (!result.ok) {
    console.warn(`[corsac] file fetch for ${activityId} refused: ${result.code}`);
    const id = (row?.payload as { corsacDocumentId?: unknown } | null)?.corsacDocumentId;
    return { ok: false, reason: "unavailable", inCorsac: typeof id === "string" ? corsacDocumentUrl(id) : null };
  }
  return { ok: true, bytes: new Uint8Array(result.bytes), contentType: result.contentType, fileName: ref.filename };
}
