import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { acquisitionIdentityClaims } from "@/db/schema";

export function normalizeDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.toLocaleLowerCase("en").replace(/^www\./, "").replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

export async function recordIdentityClaim(
  tx: DbOrTx,
  input: {
    prospectCompanyId: string;
    claimType: string;
    normalizedValue: string;
    confidence: "provisional" | "corroborated" | "strong" | "ambiguous";
    revisionId?: string | null;
    manuallyVerified?: boolean;
  },
  now = new Date(),
): Promise<string> {
  const existing = (await tx.select().from(acquisitionIdentityClaims).where(and(
    eq(acquisitionIdentityClaims.prospectCompanyId, input.prospectCompanyId),
    eq(acquisitionIdentityClaims.claimType, input.claimType),
    eq(acquisitionIdentityClaims.normalizedValue, input.normalizedValue),
    eq(acquisitionIdentityClaims.active, true),
  )).limit(1))[0];
  if (existing) {
    await tx.update(acquisitionIdentityClaims).set({
      lastSeenAt: now > existing.lastSeenAt ? now : existing.lastSeenAt,
      revisionId: input.revisionId ?? existing.revisionId,
      manuallyVerified: input.manuallyVerified ?? existing.manuallyVerified,
    }).where(eq(acquisitionIdentityClaims.id, existing.id));
    return existing.id;
  }
  const id = newId("acqclaim");
  await tx.insert(acquisitionIdentityClaims).values({ id, ...input, revisionId: input.revisionId ?? null, firstSeenAt: now, lastSeenAt: now });
  return id;
}

