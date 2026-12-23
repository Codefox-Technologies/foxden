import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { optionListItems } from "@/db/schema";

/**
 * A text that names an option of the `lost_reason` list, by key or label (case and outer spaces ignored),
 * is stored as that option's key, so one reason is not two in every breakdown; anything else is kept as
 * written.
 */
export async function lostReasonValue(db: DbOrTx, text: string | null | undefined): Promise<string | null> {
  const value = text?.trim();
  if (!value) return null;
  const [option] = await db
    .select({ key: optionListItems.key })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, "lost_reason"), sql`(${optionListItems.key} = lower(${value}) OR lower(${optionListItems.label}) = lower(${value}))`))
    .limit(1);
  return option?.key ?? value;
}

/** Its option's label where it is a key, else the words as written. */
export function lostReasonLabel(value: string | null | undefined, options: ReadonlyArray<{ key: string; label: string }>): string | null {
  if (!value) return null;
  return options.find((o) => o.key === value)?.label ?? value;
}
