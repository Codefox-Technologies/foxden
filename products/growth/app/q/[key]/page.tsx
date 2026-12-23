import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { CheckboxGroup, RadioGroup } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { ScoreScale } from "@/packages/brand/react/ScoreScale";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { READER_COPY, readerCompany, readerMayView } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { honeypotName, startStamp } from "@/lib/forms/tokens";
import { linkPageState } from "@/lib/feedback/link-page";
import { SURVEY_CARD_WORDS as SURVEY_CARD_WORDS_FOR_LINK } from "@/lib/feedback/card-markup";
import { LINK_PAGE_COPY } from "@/lib/feedback/words";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "A quick question"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export const dynamic = "force-dynamic";

/**
 * No script needed. Off, archived, or a key nobody has all say the link does not work. Opening it records
 * nothing.
 */
export default async function SurveyLinkPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const db = getDb();
  const { key } = await params;
  const query = await searchParams;
  const company = await readerCompany(db);
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) return <ReaderFrame company={company} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  const page = await linkPageState(db, key, { a: typeof query.a === "string" ? query.a : null, done: query.done === "1", band: typeof query.b === "string" ? query.b : null });
  if (!page) return <DeadLink company={company} next="shared" />;
  const s = page.survey;
  const action = `/api/public/surveys/${encodeURIComponent(key)}/page`;
  const hidden = (
    <>
      <input type="hidden" name="t" value={startStamp(s.id)} />
      {/* Hidden from people and from assistive technology; a machine that fills every field fills this one too. */}
      <div className="growth-signup-trap" aria-hidden="true">
        <label>
          Leave this empty
          <input type="text" name={honeypotName(s.id)} tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>
    </>
  );
  const note = query.again === "1" ? LINK_PAGE_COPY.again : query.many === "1" ? LINK_PAGE_COPY.tooMany : null;
  const foot = LINK_PAGE_COPY.foot(company.name);

  if (page.state === "thanks") {
    return <ReaderFrame company={company} title={LINK_PAGE_COPY.thanksTitle} intro={page.thanks} mark="check" />;
  }
  if (page.state === "follow-up") {
    return (
      <ReaderFrame company={company} title={page.followUp} foot={foot}>
        {note ? <Alert tone="warning">{note}</Alert> : null}
        <form method="post" action={action} className="growth-stack">
          {hidden}
          <input type="hidden" name="a" value={page.token} />
          <Textarea name="w" rows={4} maxLength={2000} aria-label={LINK_PAGE_COPY.yourWords} />
          <div className="growth-reader-pair">
            <ScreenSubmit pendingLabel="Sending…">{SURVEY_CARD_WORDS_FOR_LINK.send}</ScreenSubmit>
            <a className={buttonClass({ variant: "secondary" })} href={`/q/${encodeURIComponent(key)}?done=1${page.band ? `&b=${page.band}` : ""}`}>
              {SURVEY_CARD_WORDS_FOR_LINK.skip}
            </a>
          </div>
        </form>
      </ReaderFrame>
    );
  }
  return (
    <ReaderFrame company={company} title={s.question} foot={foot}>
      {note ? <Alert tone="warning">{note}</Alert> : null}
      <form method="post" action={action} className="growth-stack">
        {hidden}
        {s.kind === "recommend" || s.kind === "rating" ? (
          <ScoreScale name="s" legend={SURVEY_CARD_WORDS_FOR_LINK.score} legendHidden min={s.scaleMin} max={s.scaleMax} lowLabel={s.lowLabel} highLabel={s.highLabel} required />
        ) : s.kind === "choice" ? (
          <>
            {s.multiple ? (
              <CheckboxGroup label={SURVEY_CARD_WORDS_FOR_LINK.answer} name="c" options={page.options} />
            ) : (
              <RadioGroup label={SURVEY_CARD_WORDS_FOR_LINK.answer} name="c" options={page.options} required />
            )}
            {s.otherLabel ? (
              <Field label={LINK_PAGE_COPY.otherWords(s.otherLabel)} optional>
                <Input name="o" maxLength={200} />
              </Field>
            ) : null}
          </>
        ) : (
          <Textarea name="w" rows={4} maxLength={2000} required aria-label={SURVEY_CARD_WORDS_FOR_LINK.answer} />
        )}
        <ScreenSubmit pendingLabel="Sending…">{SURVEY_CARD_WORDS_FOR_LINK.send}</ScreenSubmit>
      </form>
    </ReaderFrame>
  );
}
