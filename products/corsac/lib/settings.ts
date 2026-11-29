import { VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { filingKinds, type FilingKind } from "@codefox/shared/contracts/library-filing.ts";
import { eq } from "drizzle-orm";
import { z } from "zod/v3";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { normalizeOrigin, parseOriginList } from "@/lib/embed/origins";
import { LIBRARY_FILING_FROM } from "@/lib/library/filing-from";
import { LIBRARY_ROOM_DELIVERY } from "@/lib/library/room-delivery";

/**
 * The single instance_settings row (id = 'default'). Nothing seeds it at
 * install time, so this accessor creates it on first read — every column
 * has a DB default.
 */
export async function getInstanceSettings(dbx: DbOrTx) {
  await dbx.insert(instanceSettings).values({ id: "default" }).onConflictDoNothing();
  const [row] = await dbx.select().from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return row!;
}

/** A patch the settings hub refused — the message is admin-facing. */
export class InvalidSettingsError extends Error {}

export type InstanceSettingsPatch = Partial<
  Pick<
    typeof instanceSettings.$inferSelect,
    | "tsaUrls"
    | "reminderCadenceDays"
    | "reminderCap"
    | "retentionYears"
    | "defaultSharing"
    | "embedAllowedOrigins"
    | "libraryRoomDelivery"
    | "libraryFiling"
    | "libraryFilingFrom"
  >
>;

/**
 * A TSA URL an admin may set must be https, so nothing on the path can swap the answer for a stranger's; the one
 * plain-http endpoint allowed is the built-in default (DigiCert's, whose RFC 3161 token is signed and verified
 * anyway). The outbound guard (lib/seal/tsa.ts) refuses private addresses whatever the scheme.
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
    // At least one reachable TSA: an empty policy silently ships
    // un-timestamped seals (spec §6 mandates DigiCert with a fallback).
    tsaUrls: z
      .array(z.string().refine(isAllowedTsaUrl, { message: "Each TSA must be an https URL" }))
      .min(1, { message: "Configure at least one TSA URL" }),
    reminderCadenceDays: z
      .number()
      .int()
      .min(0, { message: "Reminder cadence must be 0 days or more (0 turns reminders off)" }),
    reminderCap: z.number().int().min(1, { message: "Reminder cap must be at least 1" }),
    retentionYears: z
      .number()
      .int()
      .min(1, { message: "Retention must be between 1 and 30 years" })
      .max(30, { message: "Retention must be between 1 and 30 years" }),
    // The ladder's own values, not a free string — a level the app would have
    // to fold is refused here as well as by the CHECK constraint. Typed back to
    // `Visibility` because zod widens a runtime array to `string`, and the
    // column is typed: losing the narrowing here would push a cast into the
    // update below, further from the validation that earns it.
    defaultSharing: z
      .enum(VISIBILITY_ORDER as unknown as [Visibility, ...Visibility[]])
      .transform((v): Visibility => v),
    // Exact origins only: a wildcard or a path would widen who may frame the
    // signing page, so a bad entry refuses the whole patch.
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
    // Who a Vulpes room's signed documents go to (0034); the CHECK holds the same three.
    libraryRoomDelivery: z.enum(LIBRARY_ROOM_DELIVERY),
    // What is filed in Vulpes Library (0035): the contract's kinds for Corsac, each at most once.
    libraryFiling: z
      .array(z.enum(filingKinds("corsac") as [FilingKind<"corsac">, ...FilingKind<"corsac">[]]))
      .transform((kinds) => [...new Set(kinds)]),
    // Which signed documents filing takes (0043); the CHECK holds the same two.
    libraryFilingFrom: z.enum(LIBRARY_FILING_FROM),
  })
  .partial();

/**
 * Validate and apply a partial settings patch. Validation runs before any
 * write, so a rejected patch leaves the row exactly as it was.
 */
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
