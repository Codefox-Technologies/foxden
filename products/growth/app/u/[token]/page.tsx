import type { Metadata } from "next";
import NextLink from "next/link";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { Link } from "@/packages/brand/react/Link";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { ReaderAddress } from "@/components/reader/ReaderAddress";
import { endingOn, READER_COPY, readerCompany, readerMayView, readUnsubscribe } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { tokenOf } from "@/lib/campaigns/tokens";
import { issue } from "@/lib/public/issued";
import { Alert } from "@/packages/brand/react/Notice";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Unsubscribe"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * Opening it changes nothing (a mail scanner opens links too): the button does it. A mail app's one-click posts
 * to this same address, and `proxy.ts` hands that POST on. No session is read or made here.
 */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams?: Promise<{ again?: string }> }) {
  const { token } = await params;
  const again = (await searchParams)?.again === "1";
  const db = getDb();
  // The company's name heads the card even when the link does not work.
  const ours = await readerCompany(db);
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={ours} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  if (token === "preview") {
    return (
      <ReaderFrame
        company={ours}
        title="This is a test email's unsubscribe link"
        intro="In an email, this link is each reader's own. It opens a page like this one, where one press unsubscribes them from the topic the email went out on."
      />
    );
  }
  const view = await readUnsubscribe(db, tokenOf(token));
  if (!view) {
    return <DeadLink company={ours} next="unsubscribe" />;
  }
  const { company, topic } = view;
  if (!view.email) {
    return <ReaderFrame company={company} title={READER_COPY.gone.title} intro={READER_COPY.gone.body(company.name)} />;
  }
  const preferences = (
    <Link asChild>
      <NextLink href={view.preferences} className="growth-reader-link">
        Choose what you get instead
      </NextLink>
    </Link>
  );
  if (view.state === "unsubscribed") {
    const mayReturn = view.doNotMail === null || view.doNotMail === "unsubscribed";
    return (
      <ReaderFrame company={company} title="You are unsubscribed" intro={`You will not get ‘${topic.name}’ from ${company.name} again, at ${view.email}.`} mark="check" foot={mayReturn ? readerFoot(company) : undefined}>
        <div className="growth-reader-part">
          {mayReturn ? (
            <form method="post" action={`/api/public/resubscribe/${encodeURIComponent(token)}`} className="growth-reader-again">
              {again ? <Alert tone="warning">{READER_COPY.again}</Alert> : null}
              {/* Issued as the page is drawn: Subscribe again counts only with it (a scanner's submit does not). */}
              <input type="hidden" name="issued" value={issue(token, "resubscribe")} />
              <span>Unsubscribed by mistake?</span>
              <ScreenSubmit variant="secondary" pendingLabel="Subscribing…">
                Subscribe again
              </ScreenSubmit>
            </form>
          ) : (
            <p className="growth-reader-part-text">To get mail from {company.name} again, reply to one of their emails and ask.</p>
          )}
          {preferences}
        </div>
      </ReaderFrame>
    );
  }
  return (
    <ReaderFrame company={company} title={`Unsubscribe from ‘${topic.name}’?`} intro={`No more ‘${topic.name}’ emails from ${endingOn(company.name)} Anything else you signed up for stays as it is.`} foot={readerFoot(company)}>
      <form method="post" action={`/api/public/unsubscribe/${encodeURIComponent(token)}`} className="growth-reader-form">
        <input type="hidden" name="from" value="page" />
        <ReaderAddress email={view.email} />
        <ScreenSubmit pendingLabel="Unsubscribing…">Unsubscribe</ScreenSubmit>
      </form>
      <div className="growth-reader-part">{preferences}</div>
    </ReaderFrame>
  );
}
