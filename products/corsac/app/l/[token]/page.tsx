import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { isLinkLive, LINK_SHARING_COPY } from "@codefox/shared/access";
import pub from "@/app/public-pages.module.css";
import { PUBLIC_COLUMN, PublicPage } from "@/components/brand/BrandScreen";
import { clientIp } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { linkRateLimited, resolveDocumentLink } from "@/lib/documents/links";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import styles from "./link.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Shared document" };

// The link may be revoked or expire between loads — never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Public share-link view (0019): "anyone with the link can view." No auth — the
 * token IS the entitlement, the same posture as the verification page. It shows
 * the source PDF and nothing else: a link is a READER, so there is no timeline,
 * no signer identity, no dashboard chrome — just the document someone chose to
 * share. The PDF bytes come from the token-scoped `/api/l/[token]/pdf` route.
 *
 * A dead link (missing, revoked, expired) 404s rather than explaining itself,
 * so a stale URL never confirms a document exists.
 */
export default async function SharedLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ip = clientIp(await headers());
  if (linkRateLimited(ip)) {
    return (
      <PublicPage label="Shared document">
        <HeadBand composition="record" maxWidth={PUBLIC_COLUMN}>
          <PageHeader
            title="Too many requests"
            description="This link has been opened too often from your network. Wait a minute and reload."
          />
        </HeadBand>
      </PublicPage>
    );
  }

  const doc = await resolveDocumentLink(db, token);
  const live =
    doc && isLinkLive({ token, expiresAt: doc.linkExpiresAt?.getTime() ?? null }, Date.now());
  if (!doc || !live || doc.deletedAt || !doc.sourceFileKey) notFound();

  return (
    <PublicPage label="Shared document">
      <HeadBand composition="record" maxWidth={PUBLIC_COLUMN}>
        <PageHeader
          title={doc.title}
          state={<Chip icon={<Icon name="link" size={14} />}>{LINK_SHARING_COPY.on}</Chip>}
        />
      </HeadBand>
      <main className={pub.main}>
        <object
          className={styles.viewer}
          data={withBasePath(`/api/l/${token}/pdf`)}
          type="application/pdf"
          aria-label={doc.title}
        >
          {/* Browsers with no inline PDF viewer fall back to a plain link. */}
          <p className={styles.fine}>
            Your browser can’t display this inline.{" "}
            <a href={withBasePath(`/api/l/${token}/pdf`)}>Open the document</a>.
          </p>
        </object>
      </main>
    </PublicPage>
  );
}
