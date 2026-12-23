import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { growthForms } from "@/lib/db/schema";

/** Replace the sites that may frame a Growth form's Pampas form. False: Growth has no such form here. */
export async function setGrowthOrigins(growthFormKey: string, origins: readonly string[]): Promise<boolean> {
  const updated = await db
    .update(growthForms)
    .set({ origins: [...new Set(origins)], updatedAt: new Date() })
    .where(eq(growthForms.growthFormKey, growthFormKey))
    .returning({ key: growthForms.growthFormKey });
  return updated.length > 0;
}
