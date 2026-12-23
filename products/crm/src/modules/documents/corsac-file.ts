import { fetchFile, type FetchFileResult } from "@codefox/shared/contracts/files.ts";
import { fileRefSchema } from "@codefox/shared/contracts/events.ts";
import { eq } from "drizzle-orm";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { corsacDocumentUrl } from "@/modules/integrations/corsac/client";

/**
 * Streams a file that lives in Corsac. Fennec never stores the bytes, only the {@link FileRef}. Corsac
 * decides whether Fennec may read the file; Fennec decides whether this person may see the deal.
 * `fetchFile` pins the URL to `CORSAC_ORIGIN`, never follows a redirect, and refuses bytes that do not
 * hash to `ref.sha256`.
 */
type FileRef = ReturnType<typeof fileRefSchema.parse>;

async function fetchCorsacFile(
  ref: FileRef,
  requestedBy: string | null,
): Promise<FetchFileResult> {
  return fetchFile({
    ref,
    app: "fennec",
    // The same secret the pair uses for events, in the reverse direction.
    secret: env().CORSAC_WEBHOOK_SECRET ?? null,
    // `href` arrives on an inbound webhook, so fetching it unchecked would let a peer point this server at any
    // host. Unset means the fetch is off, not that the pin is skipped.
    origin: env().CORSAC_ORIGIN ?? null,
    requestedBy,
  });
}

/**
 * `null` alike for no such activity, not a signed document, and a seal that had not landed: the caller
 * learns nothing about which. Parsed, not cast: the payload was written by an inbound webhook.
 */
function sealedRefOf(payload: unknown): FileRef | null {
  const sealed = (payload as { sealed?: unknown } | null)?.sealed ?? null;
  const parsed = fileRefSchema.safeParse(sealed);
  return parsed.success ? parsed.data : null;
}

/**
 * No `server-only` here: the MCP tools and the worker run this module under plain Node. When Corsac
 * refuses, `inCorsac` is where the document opens in Corsac, if the entry names it.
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
