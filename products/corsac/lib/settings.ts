import { VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { filingKinds, type FilingKind } from "@codefox/shared/contracts/library-filing.ts";
import { eq } from "drizzle-orm";
import { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { normalizeOrigin, parseOriginList } from "@/lib/embed/origins";
import { LIBRARY_FILING_FROM } from "@/lib/library/filing-from";
import { LIBRARY_ROOM_DELIVERY } from "@/lib/library/room-delivery";

/** Nothing seeds the row at install time, so the first read creates it. */
export async function getInstanceSettings(dbx: DbOrTx) {
  await dbx.insert(instanceSettings).values({ id: "default" }).onConflictDoNothing();
  const [row] = await dbx.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return row!;
}

/** The message is safe to show an admin. */
export class InvalidSettingsError extends Error {}

export type InstanceSettingsPatch = Partial<
  Pick<
    typeof instanceSettings.$inferSelect,
    | "tsaUrls"
    | "reminderCadenceDays"
    | "reminderCap"
    | "defaultSharing"
    | "embedAllowedOrigins"
    | "libraryRoomDelivery"
    | "libraryFiling"
    | "libraryFilingFrom"
  >
>;

/**
 * https, so nothing on the path can swap the answer. The one plain-http endpoint allowed is the built-in
 * default, whose token is signed and verified anyway. lib/seal/tsa.ts refuses private addresses whatever the
 * scheme.
 */
const BUILT_IN_HTTP_TSA_URLS = new Set(["http://timestamp.digicert.com"]);

function isAllowedTsaUrl(value: string): boolean {
  if (BUILT_IN_HTTP_TSA_URLS.has(value)) return true;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export const patchSchema = z
  .object({
    // At least one: an empty list would silently ship seals without a timestamp.
    tsaUrls: z
      .array(z.string().refine(isAllowedTsaUrl, { message: "Each TSA must be an https URL" }))
      .min(1, { message: "Configure at least one TSA URL" }),
    reminderCadenceDays: z
      .number()
      .int()
      .min(0, { message: "Reminder cadence must be 0 days or more (0 turns reminders off)" }),
    reminderCap: z.number().int().min(1, { message: "Reminder cap must be at least 1" }),
    // Typed back to `Visibility`, because zod widens a runtime array to `string`.
    defaultSharing: z
      .enum(VISIBILITY_ORDER as unknown as [Visibility, ...Visibility[]])
      .transform((v): Visibility => v),
    // Exact origins only: a bad entry refuses the whole patch, because a wildcard would widen who may frame the
    // signing page.
    embedAllowedOrigins: z.array(z.string()).transform((list, ctx) => {
      const bad = list.find((o) => !normalizeOrigin(o));
      if (bad !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: `"${bad}" is not an origin: use https://host[:port], with no path and no wildcard`,
        });
        return z.NEVER;
      }
      return parseOriginList(list);
    }),
    // The CHECK holds the same three.
    libraryRoomDelivery: z.enum(LIBRARY_ROOM_DELIVERY),
    // Each kind at most once.
    libraryFiling: z
      .array(z.enum(filingKinds("corsac") as [FilingKind<"corsac">, ...FilingKind<"corsac">[]]))
      .transform((kinds) => [...new Set(kinds)]),
    // The CHECK holds the same two.
    libraryFilingFrom: z.enum(LIBRARY_FILING_FROM),
  })
  .partial();

/** Validation runs before any write, so a rejected patch changes nothing. */
export async function updateInstanceSettings(
  dbx: DbOrTx,
  patch: InstanceSettingsPatch,
): Promise<void> {
  const parsed = patchSchema.safeParse(patch);
  if (!parsed.success) throw new InvalidSettingsError(parsed.error.issues[0]!.message);
  await getInstanceSettings(dbx); // the row may not exist yet
  await dbx
    .update(instanceSettings)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(instanceSettings.id, "default"));
}
