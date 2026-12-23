import { Suspense, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { growthScoreWords, type GrowthPersonLine } from "@codefox/shared/contracts/growth-fennec.ts";
import { newId } from "@/common/ids";
import { Popup } from "@/components/popup";
import { CardSkeleton, Fact, Facts, RecordCard, Unset } from "@/components/record/parts";
import { timeAgo } from "@/components/ui";
import { db } from "@/db/client";
import { marketingOf } from "@/modules/integrations/growth/person";
import { marketingOfRecord, type MarketingSubject } from "@/modules/integrations/growth/record";
import { AddToSequenceForm, StopOutreachForm, StopRecordOutreachForm } from "./forms";
import { AppNote, FromApp } from "@brand/react/OtherApp";

export type SwiftScore = { score: number | null; band: string | null; url: string | null };

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="underline underline-offset-2" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * Asked as the page opens, behind its own skeleton, so a slow answer never holds the record. `score` is
 * the one Fennec keeps, on a page that does not show it already.
 */
export function SwiftCard(props: { contactId: string; userId: string; score?: SwiftScore }) {
  return (
    <Suspense fallback={<CardSkeleton height={240} lines={4} facts />}>
      <Marketing {...props} />
    </Suspense>
  );
}

async function Marketing({ contactId, userId, score }: { contactId: string; userId: string; score?: SwiftScore }) {
  const [t, locale, view] = await Promise.all([getTranslations("swift"), getLocale(), marketingOf(db, { contactId, userId })]);
  if (view.state === "off") return null;
  const scored =
    score && score.score !== null ? (
      <Fact label={t("score")}>{score.url ? <Out href={score.url}>{growthScoreWords({ score: score.score, band: score.band })}</Out> : growthScoreWords({ score: score.score, band: score.band })}</Fact>
    ) : null;
  if (view.state === "silent" || !view.known) {
    return (
      <RecordCard title={t("title")}>
        {scored ? <Facts>{scored}</Facts> : null}
        {view.state === "silent" ? (
          <AppNote app="growth" state="silent" className="px-5 py-4">{t("silent")}</AppNote>
        ) : (
          <p className="px-5 py-4 text-sm text-muted-foreground">{t("unknown")}</p>
        )}
      </RecordCard>
    );
  }
  const lines = (items: GrowthPersonLine[]) =>
    items.map((item, i) => (
      <div key={i}>
        <Out href={item.url}>{item.name}</Out>
        <span className="block text-xs font-normal text-muted-foreground">{item.at ? `${item.words}, ${timeAgo(item.at, locale)}` : item.words}</span>
      </div>
    ));
  const live = view.enrolments.some((e) => e.live);
  const { add } = view;
  return (
    <RecordCard title={t("title")} head={<FromApp app="growth" href={view.url}>{t("open")}</FromApp>}>
      <Facts>
        {scored}
        {view.doNotMail ? <Fact label={t("mail")}><span className="text-danger-700">{view.doNotMail}</span></Fact> : null}
        <Fact label={t("topics")}>{view.topics.length ? view.topics.join(", ") : <Unset>{t("noTopics")}</Unset>}</Fact>
        {view.segments.length ? <Fact label={t("segments")}>{view.segments.map((s, i) => <div key={i}><Out href={s.url}>{s.name}</Out></div>)}</Fact> : null}
        {view.campaigns.length ? <Fact label={t("emails")}>{lines(view.campaigns)}</Fact> : null}
        {view.journeys.length ? <Fact label={t("journeys")}>{lines(view.journeys)}</Fact> : null}
        <Fact label={t("outreach")}>{view.enrolments.length ? lines(view.enrolments) : <Unset>{t("noOutreach")}</Unset>}</Fact>
      </Facts>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3.5">
        {!add.ok ? (
          <p className="text-xs text-muted-foreground">{add.words}</p>
        ) : add.sequences.length ? (
          <Popup label={t("add")} title={t("add")} description={t("addHint")}>
            <AddToSequenceForm contactId={contactId} pressKey={newId("add")} sequences={add.sequences} />
          </Popup>
        ) : live ? null : (
          <p className="text-xs text-muted-foreground">{t("noSequences")}</p>
        )}
        {live ? (
          <Popup label={t("stop")} title={t("stop")} description={t("stopHint")} dialogSize="sm">
            <StopOutreachForm contactId={contactId} />
          </Popup>
        ) : null}
      </div>
    </RecordCard>
  );
}

/**
 * Behind its own boundary. Marketing has nothing to say about most records, so there is no skeleton, and
 * no card for a record it has seen no touch of, or while it does not answer.
 */
export function SwiftRecordCard(props: { subject: MarketingSubject; userId: string }) {
  return (
    <Suspense fallback={null}>
      <RecordMarketing {...props} />
    </Suspense>
  );
}

async function RecordMarketing({ subject, userId }: { subject: MarketingSubject; userId: string }) {
  const [t, locale, view] = await Promise.all([getTranslations("swift"), getLocale(), marketingOfRecord(db, { subject, userId })]);
  if (view.state !== "answered" || !view.known || (!view.touches.length && !view.outreach.length)) return null;
  const deal = "dealId" in subject;
  const line = (item: GrowthPersonLine & { person: string }, i: number) => (
    <div key={i}>
      <Out href={item.url}>{item.name}</Out>
      <span className="block text-xs font-normal text-muted-foreground">{[item.person, item.words, item.at ? timeAgo(item.at, locale) : null].filter(Boolean).join(", ")}</span>
    </div>
  );
  return (
    <RecordCard title={t("title")} head={view.url ? <FromApp app="growth" href={view.url}>{t("open")}</FromApp> : undefined}>
      <Facts>
        <Fact label={t(deal ? "broughtBy" : "firstTouch")}>{view.source ? line(view.source, 0) : <Unset>{t(deal ? "notBrought" : "noTouches")}</Unset>}</Fact>
        {view.touches.length ? (
          <Fact label={t("touches")}>
            {view.touches.map(line)}
            {view.touchCount > view.touches.length ? <span className="block text-xs font-normal text-muted-foreground">{t("touchCount", { count: view.touchCount })}</span> : null}
          </Fact>
        ) : null}
        <Fact label={t("outreach")}>{view.outreach.length ? view.outreach.map(line) : <Unset>{t("nobodyInOutreach")}</Unset>}</Fact>
      </Facts>
      {view.outreach.some((e) => e.live) ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3.5">
          <Popup label={t("stop")} title={t("stop")} description={t("stopRecordHint")} dialogSize="sm">
            <StopRecordOutreachForm subject={subject} />
          </Popup>
        </div>
      ) : null}
    </RecordCard>
  );
}
