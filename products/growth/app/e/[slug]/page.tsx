import type { Metadata } from "next";
import { headers } from "next/headers";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { GoneCard } from "@/components/reader/GoneCard";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { clientIp } from "@/lib/auth/request-guard";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { ARCHIVE_GONE, ARCHIVE_PAGE_WORDS } from "@/lib/emails/words";
import { archiveIndex } from "@/lib/emails/archive-render";
import { customerMetadata } from "@/lib/public/company-card";
import { SITE_LIMITS } from "@/lib/pages/serve";
import { TOO_MANY } from "@/lib/pages/words";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ page?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const db = getDb();
  const [company, index] = await Promise.all([readerCompany(db), archiveIndex(db, slug)]);
  if (!index) return { ...customerMetadata(company, ARCHIVE_GONE.title), robots: { index: false, follow: false } };
  return {
    ...customerMetadata(company, index.topic.name, index.topic.description ?? undefined),
    alternates: { types: { "application/rss+xml": index.feedUrl } },
    ...(index.searchEngines ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function ArchiveIndexPage({ params, searchParams }: Props) {
  const [{ slug }, { page }] = await Promise.all([params, searchParams]);
  const db = getDb();
  const company = await readerCompany(db);
  if (!rateLimitInfo("growth-site-serve", clientIp(await headers()) ?? "unknown", SITE_LIMITS.serve).ok) return <GoneCard title={TOO_MANY.title} description={TOO_MANY.body} />;
  const n = Number(page ?? "1");
  const index = Number.isInteger(n) && n >= 1 && n <= 500 ? await archiveIndex(db, slug, n) : null;
  if (!index) return <GoneCard title={ARCHIVE_GONE.title} description={ARCHIVE_GONE.description} />;
  const pages = (
    <>
      {index.page > 1 ? <a href={index.page === 2 ? `/e/${slug}` : `/e/${slug}?page=${index.page - 1}`}>{ARCHIVE_PAGE_WORDS.newer}</a> : null}
      {index.more ? <a href={`/e/${slug}?page=${index.page + 1}`}>{ARCHIVE_PAGE_WORDS.older}</a> : null}
    </>
  );
  return (
    <ReaderFrame company={company} title={index.topic.name} intro={index.topic.description ?? undefined} foot={index.signUpUrl ? ARCHIVE_PAGE_WORDS.foot(company.name, index.topic.name) : undefined}>
      {index.signUpUrl ? (
        <a className={buttonClass({ variant: "primary", size: "touch", block: true })} href={index.signUpUrl}>
          {ARCHIVE_PAGE_WORDS.signUp}
        </a>
      ) : null}
      {index.entries.length ? (
        <ol className="growth-reader-issues" aria-label={`${index.topic.name}: the emails sent`}>
          {index.entries.map((e) => (
            <li key={e.href} className="growth-reader-issue">
              <a href={e.href}>
                <p className="growth-reader-issue-day">{e.day}</p>
                <p className="growth-reader-issue-subject">{e.subject}</p>
                {e.preview ? <p className="growth-reader-issue-preview">{e.preview}</p> : null}
                {/* eslint-disable-next-line @next/next/no-img-element -- the email's own picture, at the address it was sent with */}
                {e.picture ? <img className="growth-reader-issue-picture" src={e.picture.src} alt={e.picture.alt} loading="lazy" /> : null}
              </a>
            </li>
          ))}
        </ol>
      ) : (
        <p className="growth-signup-intro">{ARCHIVE_PAGE_WORDS.empty}</p>
      )}
      <p className="growth-reader-pages">
        {pages}
        <a className="growth-reader-link fx-link" href={index.feedUrl}>
          {ARCHIVE_PAGE_WORDS.feed}
        </a>
      </p>
    </ReaderFrame>
  );
}
