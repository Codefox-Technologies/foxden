import type { Metadata } from "next";
import NextLink from "next/link";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { Link } from "@/packages/brand/react/Link";
import { AnswerForm } from "@/components/feedback/AnswerForm";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { READER_COPY, readerCompany, readerMayView } from "@/lib/campaigns/reader";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { readAnswerPage } from "@/lib/feedback/answers";
import { ANSWER_COPY, REVIEW_COPY } from "@/lib/feedback/words";
import { getReviewSite } from "@/lib/feedback/reviews";
import { buttonClass } from "@/packages/brand/react/controls";
import { surveyDefaults } from "@/lib/feedback/words";
import { publicToken } from "@/lib/public/guard";
import { issue } from "@/lib/public/issued";
import { Alert } from "@/packages/brand/react/Notice";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "A quick question"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export const dynamic = "force-dynamic";

const day = (at: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(at);

/**
 * Opening it records nothing (a mail scanner opens every link it finds): only Send does. The thank-you is the
 * same for every score. An erased reader is told nothing is held about them. `/f/preview` is a test email's
 * stand-in, where nothing is saved.
 */
export default async function AnswerPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb();
  const raw = (await params).token;
  const query = await searchParams;
  const chosen = typeof query.s === "string" ? query.s : undefined;
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={await readerCompany(db)} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  if (raw === "preview") {
    const company = await readerCompany(db);
    const d = surveyDefaults("recommend", await companyName(db));
    const n = typeof chosen === "string" && /^\d{1,2}$/.test(chosen) && Number(chosen) <= 10 ? Number(chosen) : null;
    return (
      <ReaderFrame company={company} title={d.question} intro={ANSWER_COPY.previewIntro}>
        <AnswerForm action="#" preview issued="" survey={{ question: d.question, lowLabel: d.lowLabel, highLabel: d.highLabel, scaleMin: 0, scaleMax: 10, followUp: d.followUp }} pressed={n} />
      </ReaderFrame>
    );
  }
  const token = publicToken(raw) ?? "";
  const view = await readAnswerPage(db, token, chosen);
  if (view.state === "bad") return <DeadLink company={view.company} />;
  if (view.state === "gone") return <ReaderFrame company={view.company} title={READER_COPY.gone.title} intro={READER_COPY.gone.body(view.company.name)} />;
  // Their words' own page is reachable from this link whatever happened to the survey (closed, archived, quoting
  // off).
  const words = view.words ? (
    <p className="growth-reader-again">
      {view.words.state === "agreed" ? (
        <>
          {ANSWER_COPY.wordsAgreed(view.company.name, day(view.words.at))}{" "}
          <Link asChild>
            <NextLink href={view.words.link} className="growth-reader-link">
              {ANSWER_COPY.wordsLink}
            </NextLink>
          </Link>
        </>
      ) : (
        ANSWER_COPY.wordsWithdrawn(day(view.words.at))
      )}
    </p>
  ) : null;
  if (view.state === "closed") {
    return (
      <ReaderFrame company={view.company} title={ANSWER_COPY.closedTitle} intro={ANSWER_COPY.closed(view.company.name)}>
        {words}
      </ReaderFrame>
    );
  }
  const at = `/f/${encodeURIComponent(token)}`;
  if (query.done === "1") {
    // The same page whatever the score: it never reads the answer. A review is asked of every answerer alike, or
    // of none.
    const site = view.survey.reviewSiteId ? await getReviewSite(db, view.survey.reviewSiteId) : null;
    const ask = site && !site.removedAt && site.url && site.kind !== "own_page" ? site : null;
    // The band changes words only, so the review button above is still everyone's or no one's.
    const band = query.b === "low" || query.b === "middle" || query.b === "high" ? query.b : null;
    return (
      <ReaderFrame company={view.company} title={ANSWER_COPY.thanksTitle} intro={band ? view.survey.thanksByBand[band] : view.survey.thanks} mark="check">
        {ask ? (
          <div className="growth-reader-part">
            <p className="growth-reader-part-text">{REVIEW_COPY.thanksAsk(ask.name)}</p>
            <a className={buttonClass({ variant: "secondary" })} href={ask.url!} target="_blank" rel="noopener noreferrer">
              {ask.buttonLabel}
            </a>
          </div>
        ) : null}
        {words}
        <p className="growth-reader-again">
          <Link asChild>
            <NextLink href={at} className="growth-reader-link">
              {ANSWER_COPY.change}
            </NextLink>
          </Link>
        </p>
      </ReaderFrame>
    );
  }
  const previous = view.previous;
  const long = typeof query.long === "string" && /^\d{1,7}$/.test(query.long) ? Number(query.long) : null;
  const note = long !== null ? ANSWER_COPY.long(long) : query.missing === "1" ? ANSWER_COPY.missing : query.changed === "1" ? ANSWER_COPY.changed : query.again === "1" ? ANSWER_COPY.again : null;
  return (
    <ReaderFrame company={view.company} title={view.survey.question} intro={previous ? ANSWER_COPY.answeredBefore(day(previous.answeredAt)) : undefined} foot={readerFoot(view.company)}>
      {note ? <Alert tone="warning">{note}</Alert> : null}
      {words}
      <AnswerForm
        action={`/api/public/answers/${encodeURIComponent(token)}`}
        survey={view.survey}
        pressed={view.chosen}
        issued={issue(token, "answer", view.quote?.wording ?? "")}
        quote={view.quote ?? undefined}
      />
    </ReaderFrame>
  );
}
