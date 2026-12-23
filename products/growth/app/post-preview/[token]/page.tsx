import type { Metadata } from "next";
import { headers } from "next/headers";
import { Fragment } from "react";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { CompanyMark } from "@/components/reader/CompanyMark";
import { DeadLink } from "@/components/reader/DeadLink";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { companyFaceName, PostPreview } from "@/components/social/PostPreview";
import { readerCompany, READER_COPY } from "@/lib/campaigns/reader";
import { readerStyle } from "@/lib/campaigns/reader-look";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";
import { commentRefusal, openShareLink, previewMayView, type CommentResult } from "@/lib/social/share-links";
import { COMMENT_REFUSE, SHARE_LIMITS } from "@/lib/social/share-words";
import { Alert } from "@/packages/brand/react/Notice";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { Textarea } from "@/packages/brand/react/inputs";
import "@/components/social/social.css";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Post preview"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * For someone outside. Opening it changes nothing, and it never shows a note, a member's address or anything
 * else of the company's.
 */
export default async function PostPreviewPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string; problem?: string }> }) {
  const { token } = await params;
  const query = await searchParams;
  const db = getDb();
  const company = await readerCompany(db);
  if (!previewMayView(firstHopClientIp(await headers()) ?? null)) return <ReaderFrame company={company} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  const opened = await openShareLink(db, token);
  if (!opened) return <DeadLink company={company} next="shared" />;
  const { shown } = opened;
  const media = `/api/public/post-share/${encodeURIComponent(token)}`;
  const face = companyFaceName(shown.accounts.map((a) => ({ displayName: a.displayName, handle: a.handle, whose: a.company ? "company" : "someone" })));
  const problem = query.problem && query.problem in COMMENT_REFUSE ? commentRefusal(query.problem as Exclude<CommentResult, "added">) : null;
  return (
    <main className="growth-signup growth-reader-page growth-post-shared" style={readerStyle(company.accent)}>
      <section className="growth-signup-card">
        <CompanyMark company={company} />
        <div className="growth-signup-done">
          <h1 className="growth-signup-title">A post to look at</h1>
          <p className="growth-signup-intro">
            {shown.publishAt ? (
              <>
                Planned for <LocalTime at={shown.publishAt} format="datetime" />.
              </>
            ) : (
              "No time is planned yet."
            )}
          </p>
        </div>
        {shown.accounts.map((a) => (
          <Fragment key={a.id}>
          <PostPreview
            rendition={a.rendition}
            account={{ network: a.network, networkLabel: a.networkLabel, handle: a.handle, displayName: a.displayName, practice: a.practice, whose: a.company ? "company" : "someone" }}
            companyFace={face}
            logo={a.company ? company.logoUrl : null}
            comment={a.rendition.comment ?? null}
            pictureSrc={(id) => (shown.pictures[id] ? `${media}/picture/${shown.pictures[id]}` : null)}
            cardImage={(key) => (key ? `${media}/card/${key.replace(/^cards\//, "")}` : null)}
            videoSrc={(id) => `${media}/video/${encodeURIComponent(id)}`}
          />
          {a.rendition.document ? (
            <p className="growth-signup-foot">
              <a href={`${media}/document/${encodeURIComponent(a.rendition.document.documentId)}`}>{a.rendition.document.title || "The PDF"}</a>
              {` (PDF, ${a.rendition.document.pages} ${a.rendition.document.pages === 1 ? "page" : "pages"})`}
            </p>
          ) : null}
          </Fragment>
        ))}
        {query.sent ? <Alert tone="success">Your comment was sent.</Alert> : problem ? <Alert tone="warning">{problem}</Alert> : null}
        <form method="post" action={media} className="growth-signup-form">
          <input type="hidden" name="seen" value={shown.print} />
          <ScreenField label="Your name" name="name" autoComplete="name" maxLength={SHARE_LIMITS.name} />
          <Textarea aria-label="Your comment" name="words" placeholder="Your comment" rows={4} required maxLength={SHARE_LIMITS.words} />
          <ScreenSubmit pendingLabel="Sending…">Send comment</ScreenSubmit>
        </form>
        <p className="growth-signup-foot">{`This page is ${company.name}'s. Your name and comment are read by the people who work on this post. It never asks for a password or a payment.`}</p>
      </section>
    </main>
  );
}
