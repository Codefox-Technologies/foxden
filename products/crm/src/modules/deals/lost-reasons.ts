import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { optionListItems } from "@/db/schema";

/**
 * A lost reason is stored as its option's key (DEAL-05, the configuration
 * plan's Day 6): "Budget" and "budget " were two reasons in every breakdown,
 * and renaming an option split the losses before the rename from those after.
 * Whatever a person, an agent or a rule sends, a text that names an option of
 * the instance's `lost_reason` list (its key, or its label, capitals and the
 * spaces around it ignored) is stored as that option's key; anything else is
 * kept as the words written. Migration 0185 did the same to the rows before it.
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

/** How a stored lost reason reads: its option's label where it is a key, else the words as written. Pure. */
export function lostReasonLabel(value: string | null | undefined, options: ReadonlyArray<{ key: string; label: string }>): string | null {
  if (!value) return null;
  return options.find((o) => o.key === value)?.label ?? value;
}
