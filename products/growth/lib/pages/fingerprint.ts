import { createHash } from "node:crypto";
import { stable } from "@/lib/campaigns/fingerprint";
import type { PageDocument } from "./document";

/**
 * What a person looked at before they published: `publishPage` takes it again under the page's lock and refuses when
 * they differ.
 */
export function pageFingerprint(page: { draft: PageDocument; slug: string; domainId: string | null; isHome: boolean }): string {
  return createHash("sha256")
    .update(stable({ draft: page.draft, slug: page.slug, domain: page.domainId, home: page.isHome }))
    .digest("base64url")
    .slice(0, 22);
}

export const sameDocument = (a: PageDocument, b: PageDocument): boolean => stable(a) === stable(b);

/**
 * The version asked for and where it would go live: `publishAsked` takes it again under the page's lock, so a page
 * moved to another address after the person looked is never published there.
 */
export function releaseFingerprint(ask: { versionId: string; slug: string; domainId: string | null; isHome: boolean }): string {
  return createHash("sha256")
    .update(stable({ version: ask.versionId, slug: ask.slug, domain: ask.domainId, home: ask.isHome }))
    .digest("base64url")
    .slice(0, 22);
}
