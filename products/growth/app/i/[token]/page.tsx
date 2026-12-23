import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { CopyButton } from "@/packages/brand/react/copy";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { READER_COPY, readerCompany, readerMayView } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { linkToShare } from "@/lib/feedback/referral-links";
import { readInviteStopToken } from "@/lib/feedback/tokens";
import { REFERRAL_COPY } from "@/lib/feedback/words";
import { publicToken } from "@/lib/public/guard";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), REFERRAL_COPY.inviteTitle), robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export const dynamic = "force-dynamic";

/**
 * Opening it records nothing. `/i/s.<...>` is an invited friend's stop page; `/i/preview` is a test email's
 * stand-in.
 */
export default async function InvitePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb();
  const raw = (await params).token;
  const query = await searchParams;
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={await readerCompany(db)} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  if (raw === "preview") return <ReaderFrame company={await readerCompany(db)} title="This is a preview" intro={REFERRAL_COPY.invitePreview} />;
  const token = publicToken(raw) ?? "";
  // One button puts an invited friend's address on the do-not-mail list.
  if (token.startsWith("s.")) {
    const company = await readerCompany(db);
    if (!readInviteStopToken(token)) return <DeadLink company={company} />;
    if (query.stopped === "1") return <ReaderFrame company={company} title={REFERRAL_COPY.inviteStopTitle(company.name)} intro={REFERRAL_COPY.inviteStopped(company.name)} />;
    return (
      <ReaderFrame company={company} title={REFERRAL_COPY.inviteStopTitle(company.name)} intro={REFERRAL_COPY.inviteStopIntro(company.name)} foot={readerFoot(company)}>
        <form method="post" action={`/api/public/invites/${encodeURIComponent(token)}`} className="growth-signup-form">
          <input type="hidden" name="from" value="page" />
          <ScreenSubmit pendingLabel="Stopping…">{REFERRAL_COPY.inviteStopButton}</ScreenSubmit>
        </form>
      </ReaderFrame>
    );
  }
  const company = await readerCompany(db);
  const link = await linkToShare(db, token);
  if (!link) return <DeadLink company={company} next="shared" />;
  return (
    <ReaderFrame company={company} title={REFERRAL_COPY.inviteOffTitle} intro={REFERRAL_COPY.inviteOff}>
      <CopyButton value={link} label="Copy your link" />
    </ReaderFrame>
  );
}
