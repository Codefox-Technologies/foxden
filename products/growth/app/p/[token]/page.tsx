import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { RadioGroup, Switch } from "@/packages/brand/react/Choice";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { ServiceMark, type ServiceMarkId } from "@/packages/brand/react/ServiceMark";
import { Alert } from "@/packages/brand/react/Notice";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { endingOn, READER_COPY, readerCompany, readerMayView, readPreferences } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { readPreferencesToken, tokenOf } from "@/lib/campaigns/tokens";
import { customerMetadata } from "@/lib/public/company-card";
import { adsPreferenceOf } from "@/lib/paid/preferences";
import { aSiteRemembers, visitsStopped } from "@/lib/revenue/people";
import { VISITS_COPY } from "@/lib/revenue/words";
import { liveModel, scoringOn } from "@/lib/scoring/live";
import { scoringStopped } from "@/lib/scoring/people";
import { SCORE_COPY } from "@/lib/scoring/words";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Your email preferences"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * No session: the token is the credential. Turning a topic back on is the reader's own choice, and is recorded
 * as theirs.
 */
const NETWORKS: Readonly<Record<string, ServiceMarkId>> = { google: "google", facebook: "facebook", instagram: "instagram", linkedin: "linkedin", bing: "bing", microsoft: "microsoft", meta: "meta" };

function withMarks(words: string) {
  return words.split(/\b(Google|Facebook|Instagram|LinkedIn|Bing|Microsoft|Meta)\b/).map((part, i) => {
    const mark = i % 2 === 1 ? NETWORKS[part.toLowerCase()] : undefined;
    return mark ? (
      <span key={i} className="growth-reader-net">
        <ServiceMark service={mark} size={14} />
        {part}
      </span>
    ) : (
      part
    );
  });
}

export default async function PreferencesPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token } = await params;
  const saved = (await searchParams).saved;
  const db = getDb();
  const ours = await readerCompany(db);
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={ours} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  const view = await readPreferences(db, tokenOf(token));
  if (!view) {
    return <DeadLink company={ours} />;
  }
  const { company } = view;
  if (!view.email) {
    return <ReaderFrame company={company} title={READER_COPY.gone.title} intro={READER_COPY.gone.body(company.name)} />;
  }
  const stopped = view.doNotMail !== null && view.doNotMail !== "unsubscribed";
  const ads = await adsPreferenceOf(db, readPreferencesToken(tokenOf(token))!.contactId);
  // The person's own objection to their visits being connected to them, clearly and apart.
  const contactId = readPreferencesToken(tokenOf(token))?.contactId ?? null;
  const visits = contactId ? await visitsStopped(db, contactId) : null;
  const offerVisits = Boolean(visits) || (await aSiteRemembers(db));
  // Offered while scoring is on, or to a person who used it.
  const scoreStopped = contactId ? await scoringStopped(db, contactId) : null;
  const offerScore = Boolean(scoreStopped) || scoringOn(await liveModel(db));
  const action = `/api/public/preferences/${encodeURIComponent(token)}`;
  return (
    <ReaderFrame company={company} title="What you get from us" intro={`Choose what ${company.name} sends to ${view.email}.`} foot={readerFoot(company)}>
      {saved === "everything" ? (
        <Alert tone="success" title="You are unsubscribed from everything">
          Nothing more will be sent to {view.email}.
        </Alert>
      ) : saved === "yes" ? (
        <Alert tone="success" title="Saved">
          Your choices are saved.
        </Alert>
      ) : null}
      <form method="post" action={action} className="growth-reader-form growth-reader-choices">
        {stopped ? <p className="growth-reader-part-text">Mail to this address is stopped for now. To get mail from {company.name} again, reply to one of their emails and ask.</p> : null}
        <section className="growth-reader-section" aria-labelledby="growth-reader-emails">
          <h2 id="growth-reader-emails" className="growth-reader-part-title">
            Emails
          </h2>
          {view.topics.length ? (
            <ul className="growth-reader-topics" aria-label="Topics">
              {view.topics.map((t) => (
                <li key={t.id}>
                  <Switch name="topic" value={t.id} defaultChecked={t.subscribed} label={t.name} description={t.description || undefined} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="growth-reader-part-text">You are not signed up to anything from {endingOn(company.name)}</p>
          )}
        </section>
        <section className="growth-reader-section" aria-labelledby="growth-reader-ads">
          <h2 id="growth-reader-ads" className="growth-reader-part-title">
            Ads
          </h2>
          <p className="growth-reader-ads-words">{withMarks(ads.words)}</p>
          <input type="hidden" name="ads_version" value={ads.version} />
          <input type="hidden" name="ads_shown" value={ads.answer ?? ""} />
          <RadioGroup
            name="ads"
            aria-labelledby="growth-reader-ads"
            orientation="horizontal"
            defaultValue={ads.answer ?? ""}
            options={[
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ]}
          />
        </section>
        <ScreenSubmit pendingLabel="Saving…">Save my choices</ScreenSubmit>
      </form>
      <section className="growth-reader-section growth-reader-others" aria-labelledby="growth-reader-more">
        <h2 id="growth-reader-more" className="fx-sr-only">
          Other choices
        </h2>
        <ul className="growth-reader-more">
          {offerVisits ? (
            <li className="growth-reader-row">
              <h3 className="growth-reader-row-name">{VISITS_COPY.title}</h3>
              <p className="growth-reader-row-text">{visits ? VISITS_COPY.stopped : VISITS_COPY.connected}</p>
              <form method="post" action={action}>
                <input type="hidden" name="visits" value={visits ? "connect" : "stop"} />
                <ScreenSubmit variant="secondary" pendingLabel="Saving…">
                  {visits ? VISITS_COPY.connect : VISITS_COPY.stop}
                </ScreenSubmit>
              </form>
              {saved === "visits-stopped" ? <Alert tone="success" title="Done">{VISITS_COPY.stopped}</Alert> : null}
            </li>
          ) : null}
          {offerScore ? (
            <li className="growth-reader-row">
              <h3 className="growth-reader-row-name">{SCORE_COPY.readerTitle}</h3>
              <p className="growth-reader-row-text">{scoreStopped ? SCORE_COPY.readerStopped : SCORE_COPY.readerOn}</p>
              <form method="post" action={action}>
                <input type="hidden" name="score" value={scoreStopped ? "again" : "stop"} />
                <ScreenSubmit variant="secondary" pendingLabel="Saving…">
                  {scoreStopped ? SCORE_COPY.readerAgain : SCORE_COPY.readerStop}
                </ScreenSubmit>
              </form>
              {saved === "score-stopped" ? <Alert tone="success" title="Done">{SCORE_COPY.readerStopped}</Alert> : null}
            </li>
          ) : null}
          <li className="growth-reader-row">
            <h3 className="growth-reader-row-name">All our emails</h3>
            <p className="growth-reader-row-text">Nothing more is sent to you, and your address goes on the do-not-mail list so no later list can add it back.</p>
            <form method="post" action={action}>
              <input type="hidden" name="everything" value="yes" />
              <ScreenSubmit variant="secondary" pendingLabel="Unsubscribing…">
                Unsubscribe from everything
              </ScreenSubmit>
            </form>
          </li>
        </ul>
      </section>
    </ReaderFrame>
  );
}
