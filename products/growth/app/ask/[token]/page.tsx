import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { readerCompany, readerMayView, READER_COPY } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { askThanks, askView, readAskToken } from "@/lib/outbound/ask";
import { ASK_COPY } from "@/lib/outbound/words";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Contact preference"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * Opening it changes nothing (a mail scanner opens links too): Yes and No are a form that posts from this page
 * only. The token never expires while the company keeps the contact.
 */
export default async function AskPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams?: Promise<{ answered?: string }> }) {
  const { token: raw } = await params;
  const answered = (await searchParams)?.answered;
  const db = getDb();
  const ours = await readerCompany(db);
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={ours} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  let parts: ReturnType<typeof readAskToken> = null;
  try {
    parts = readAskToken(decodeURIComponent(raw));
  } catch {
    parts = null;
  }
  const view = parts ? await askView(db, parts) : null;
  if (!view) {
    return <DeadLink company={ours} />;
  }
  if (answered === "already") {
    return <ReaderFrame company={ours} title={ASK_COPY.answered.title} intro={ASK_COPY.answered.body} mark="check" />;
  }
  if (answered === "yes" || answered === "no") {
    const thanks = askThanks(answered);
    return <ReaderFrame company={ours} title={thanks.title} intro={thanks.body} mark="check" />;
  }
  const post = `/api/public/outreach-ask/${encodeURIComponent(raw)}`;
  return (
    <ReaderFrame company={ours} title={ASK_COPY.title(view.company)} intro={view.words} foot={readerFoot({ name: view.company })}>
      <form method="post" action={post} className="growth-reader-form">
        <input type="hidden" name="from" value="page" />
        <div className="growth-reader-pair">
          <ScreenSubmit name="choice" value="yes" pendingLabel="Sending…">
            {ASK_COPY.yes}
          </ScreenSubmit>
          <ScreenSubmit name="choice" value="no" variant="secondary" pendingLabel="Sending…">
            {ASK_COPY.no}
          </ScreenSubmit>
        </div>
      </form>
    </ReaderFrame>
  );
}
