import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { staffPresence } from "@/lib/feedback/staff";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { ScreenCheck, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { issue } from "@/lib/public/issued";
import { TestimonialForm } from "@/components/feedback/TestimonialForm";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { READER_COPY, readerCompany, readerMayView } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { readTestimonialPage } from "@/lib/feedback/testimonials";
import { ANSWER_COPY, TESTIMONIAL_COPY } from "@/lib/feedback/words";
import { publicToken } from "@/lib/public/guard";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "In your words"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export const dynamic = "force-dynamic";

const day = (at: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(at);

/**
 * Opening it records nothing. The same page is their words' lasting page, where they withdraw at any time.
 * `/t/preview` is a test email's stand-in.
 */
export default async function TestimonialPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb();
  const raw = (await params).token;
  const query = await searchParams;
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={await readerCompany(db)} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  if (raw === "preview") {
    const company = await readerCompany(db);
    return <ReaderFrame company={company} title="This is a preview" intro="Each reader's own page asks for a few words and their agreement to their use. Nothing is saved here." />;
  }
  const token = publicToken(raw) ?? "";
  const view = await readTestimonialPage(db, token);
  if (view.state === "bad") return <DeadLink company={view.company} />;
  if (view.state === "gone") return <ReaderFrame company={view.company} title={READER_COPY.gone.title} intro={READER_COPY.gone.body(view.company.name)} />;
  if (view.state === "closed") return <ReaderFrame company={view.company} title={TESTIMONIAL_COPY.pageClosed} intro={`Thank you for opening it. ${view.company.name} no longer asks for words here.`} />;
  if (view.state === "not_yet") return <ReaderFrame company={view.company} title={TESTIMONIAL_COPY.pageNotYetTitle} intro={TESTIMONIAL_COPY.pageNotYet(view.company.name)} />;
  if (view.state === "signing") return <ReaderFrame company={view.company} title={TESTIMONIAL_COPY.pageSigningTitle} intro={TESTIMONIAL_COPY.pageSigning(view.company.name)} />;
  const at = `/api/public/testimonials/${encodeURIComponent(token)}`;
  if (view.state === "agreed") {
    // Whatever happened since, Withdraw is here in two steps (a link, then a box a person ticks on a form this page
    // issued), so a scanner that follows links and submits forms withdraws nothing.
    if (query.withdraw === "1") {
      return (
        <ReaderFrame company={view.company} title={TESTIMONIAL_COPY.withdrawAsk} intro={TESTIMONIAL_COPY.pageWithdrawLine(view.company.name)} foot={readerFoot(view.company)}>
          {query.missing === "1" ? <Alert tone="warning">{TESTIMONIAL_COPY.withdrawMissing}</Alert> : query.again === "1" ? <Alert tone="warning">{TESTIMONIAL_COPY.again}</Alert> : null}
          <form method="post" action={at} className="growth-signup-form">
            <input type="hidden" name="action" value="withdraw" />
            <input type="hidden" name="issued" value={issue(token, "withdraw")} />
            <ScreenCheck name="sure" label={TESTIMONIAL_COPY.withdrawSure} missing={TESTIMONIAL_COPY.withdrawMissing} error={null} />
            <ScreenSubmit pendingLabel="Withdrawing…">Withdraw them</ScreenSubmit>
          </form>
        </ReaderFrame>
      );
    }
    return (
      <ReaderFrame company={view.company} title={query.done === "1" ? ANSWER_COPY.thanksTitle : "Your words"} intro={TESTIMONIAL_COPY.pageAgreed(view.company.name, day(view.agreedAt))} mark={query.done === "1" ? "check" : undefined} foot={readerFoot(view.company)}>
        <NextLink href={`/t/${encodeURIComponent(token)}?withdraw=1`} className={buttonClass({ size: "touch", block: true })}>
          Withdraw your words
        </NextLink>
      </ReaderFrame>
    );
  }
  if (view.state === "withdrawn") {
    // Taken back through this link: never given again through it.
    return <ReaderFrame company={view.company} title="You withdrew this" intro={view.withdrawnAt ? TESTIMONIAL_COPY.pageWithdrawn(day(view.withdrawnAt), view.company.name) : undefined} />;
  }
  // Agreeing is the customer's own act: while someone on the team is signed in here, the page takes no agreement.
  if ((await staffPresence(db, (await cookies()).get(SESSION_COOKIE)?.value)) === "signed_in") {
    return <ReaderFrame company={view.company} title={TESTIMONIAL_COPY.forCustomerTitle} intro={TESTIMONIAL_COPY.forCustomer} />;
  }
  return (
    <ReaderFrame company={view.company} title="In your words" foot={readerFoot(view.company)}>
      {query.changed === "1" ? <Alert tone="warning">{ANSWER_COPY.changed}</Alert> : query.again === "1" ? <Alert tone="warning">{TESTIMONIAL_COPY.again}</Alert> : null}
      <TestimonialForm action={at} issued={issue(token, "agree", view.agreement)} prompt={view.prompt} agreement={view.agreement} defaults={view.defaults} missing={query.missing === "1"} />
    </ReaderFrame>
  );
}
