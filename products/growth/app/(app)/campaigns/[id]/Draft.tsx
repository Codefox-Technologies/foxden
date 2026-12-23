import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { EmailThumb } from "@/components/campaigns/EmailThumb";
import { SpamCard } from "@/components/delivery/SpamCard";
import { ArchiveSendCard } from "@/components/emails/ArchiveSendCard";
import { WhoSeesWhatCard } from "@/components/emails/WhoSeesWhat";
import { CampaignLanguages } from "@/components/languages/CampaignLanguages";
import { StateMark } from "@/components/moments/StateMark";
import { PageHead } from "@/components/shell/PageHead";
import { SendHour } from "@/components/watching/SendHour";
import { setSendTimingAction } from "@/components/watching/send-hour-actions";
import { aiReady } from "@/lib/ai/client";
import { segmentChoices } from "@/lib/audience/segments";
import { listTopics } from "@/lib/audience/topics";
import { figure } from "@/lib/audience/words";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { audienceSplit, blockedSentence, checkCampaign, type CampaignView } from "@/lib/campaigns/campaigns";
import { campaignFingerprint } from "@/lib/campaigns/fingerprint";
import { audienceHour } from "@/lib/campaigns/send-hour";
import { TEST_LIMITS, testSentence } from "@/lib/campaigns/subject-test";
import { openTimes } from "@/lib/campaigns/suggest";
import { languagesLine, sendLanguages } from "@/lib/campaigns/translations";
import { getVersions, readTest } from "@/lib/campaigns/versions";
import { audienceWords, people, sendHourLine, cappedWords, reachWords } from "@/lib/campaigns/words";
import { getDb } from "@/lib/db/client";
import { segments, topics, type DomainStatus } from "@/lib/db/schema";
import { campaignSpam } from "@/lib/delivery/spam/check";
import { conditionRuleWords, type EmailCondition } from "@/lib/design/conditions";
import { designContext } from "@/lib/design/context";
import { archiveLine } from "@/lib/emails/archive-words";
import { MAIL_OFF } from "@/lib/email/transport";
import { languageLabel } from "@/lib/languages/codes";
import { languagesNow } from "@/lib/languages/now";
import { listSenders } from "@/lib/mail/senders";
import { DOMAIN_STATUS_COPY, messages, spreadWords } from "@/lib/mail/words";
import { calendarBetween } from "@/lib/social/calendar";
import {
  duplicateCampaignAction,
  releaseCampaignAction,
  saveAudienceAction,
  saveCampaignAsTemplateAction,
  sendCampaignTestAction,
  setCampaignPastCapAction,
  setCampaignSenderAction,
  setCampaignTestAction,
  cancelCampaignAction,
  pauseCampaignAction,
  resumeCampaignAction,
  unscheduleCampaignAction,
} from "../actions";
import { SentBackNotice, sentBackOf } from "../SentBack";
import { removeCampaignTranslationAction, startCampaignTranslationAction } from "../translation-actions";
import { AudienceChooser } from "./AudienceChooser";
import { AudienceGroup } from "./AudienceGroup";
import { CampaignControls } from "./CampaignControls";
import { PastCapSwitch, SenderPicker, TestToMe } from "./CheckControls";
import { SendChooser } from "./SendChooser";
import { TestVersions } from "./SubjectTest";

/**
 * Each choice is saved as it is made and the page read again, so what Send now releases is always what the page
 * shows (`campaignFingerprint`).
 */
export async function CampaignDraft({ campaign, user, query }: { campaign: CampaignView; user: User; query: Record<string, string | string[] | undefined> }) {
  const id = campaign.id;
  const db = getDb();
  const now = new Date();
  const [check, spam, opens, week, senders, versions, design, allTopics, segmentList, split, languages, sending, studio, hour] = await Promise.all([
    checkCampaign(db, campaign, user),
    campaignSpam(db, campaign, user),
    openTimes(db),
    calendarBetween(db, now, new Date(now.getTime() + 8 * 86_400_000), user),
    listSenders(db),
    getVersions(db, id),
    designContext(db),
    listTopics(db),
    segmentChoices(db),
    audienceSplit(db, campaign),
    languagesNow(db),
    sendLanguages(db, campaign),
    aiReady("fast"),
    audienceHour(db),
  ]);
  const blocked = blockedSentence(check);
  const receive = check.audience?.receive ?? 0;
  const from = check.sender ? `${check.sender.name}, ${check.sender.email}` : "no sender yet";
  const status = check.sender ? DOMAIN_STATUS_COPY[check.sender.domainStatus as DomainStatus] : null;
  const live = senders.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, label: `${s.name} <${s.email}>` }));
  // What the release does, said in Send now's question: the test's winner, the archive, the hours, the languages
  // and a new domain's slow start.
  const spoken = languagesLine(sending, languages.default);
  const reached = reachWords(check.reach, receive);
  const capped = check.reach?.heldBack.capped && check.frequencyCap ? cappedWords(check.reach, receive, check.frequencyCap, false) : null;
  const archived = await archiveLine(db, campaign);
  const release = (lead: string, count: number) =>
    [
      lead,
      testSentence(campaign.subjectTest, count),
      archived,
      campaign.sendTiming === "person_hour" ? sendHourLine(campaign.sendWindowHours) : null,
      spoken,
      check.spread ? spreadWords(check.spread) : null,
    ]
      .filter(Boolean)
      .join(" ");
  const summary = release(`It goes to ${reached.who} (${audienceWords(campaign)}), from ${from}.${reached.rest}`, reached.count);
  // At a later time the count cannot be known yet, while a frequency cap is on and this send keeps to it.
  const laterSummary =
    check.frequencyCap && !campaign.pastCap
      ? release(`It goes to up to ${people(receive)} (${audienceWords(campaign)}), from ${from}. Anyone at the frequency cap at that time is not sent it.`, receive)
      : summary;

  const spamFix = (key: "a" | "b" | "c") => ({
    write: { href: `/campaigns/${id}/write${key !== "a" && readTest(campaign.subjectTest)?.what === "body" ? `?version=${key}` : ""}`, label: "Write" },
    sender: { href: "/settings/sending", label: "The sender, on Settings, Sending" },
    sending: { href: "/settings/sending", label: "Settings, Sending" },
  });
  const named = check.conditions.length
    ? Object.fromEntries(
        [...(await db.select({ id: topics.id, name: topics.name }).from(topics)), ...(await db.select({ id: segments.id, name: segments.name }).from(segments))].map((r) => [r.id, r.name]),
      )
    : {};
  const conditionWords = Object.fromEntries(
    ((campaign.document.settings.conditions ?? []) as EmailCondition[]).map((c) => [c.id, conditionRuleWords(c, { topic: (t) => named[t] ?? "a topic", segment: (sg) => named[sg] ?? "a segment" })]),
  );
  const languageRows = sending.map((l) => ({ code: l.language, label: languageLabel(l.language), state: l.state, readers: l.readers, byTool: l.byTool, older: l.older }));
  const worth = worthALook(check.advice).filter((a) => a !== capped);

  return (
    <>
      <PageHead
        composition="record"
        title={campaign.name}
        state={<StateMark state="draft" />}
        actions={
          <div className="growth-actions">
            <CampaignControls
              id={id}
              name={campaign.name}
              state={campaign.state}
              manage={canManage(user)}
              pause={pauseCampaignAction}
              resume={resumeCampaignAction}
              cancel={cancelCampaignAction}
              unschedule={unscheduleCampaignAction}
              duplicate={duplicateCampaignAction}
              saveAsTemplate={saveCampaignAsTemplateAction}
            />
          </div>
        }
      />
      <SendChooser
        top={
          <>
            <SentBackNotice sentBack={sentBackOf(campaign, user.id)} />
            {capped ? <Alert tone="warning">{capped}</Alert> : null}
            {check.blocking.length ? (
              <Alert tone="danger" title={check.blocking.length === 1 ? "One thing stops it going" : `${check.blocking.length} things stop it going`}>
                <ul className="growth-notes">
                  {check.blocking.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </Alert>
            ) : null}
          </>
        }
        name={campaign.name}
        summary={summary}
        laterSummary={laterSummary}
        blocked={blocked}
        manage={canManage(user)}
        evidence={{ emails: opens.emails, opens: opens.opens, busy: week.items.filter((i) => i.id !== id).map((i) => i.at.toISOString()) }}
        release={releaseCampaignAction.bind(null, id, await campaignFingerprint(db, campaign))}
        main={
          <>
            <section className="growth-emails-sec" aria-label="The email">
              <SectionHead
                title="The email"
                actions={
                  <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={`/campaigns/${id}/write`}>
                    <Icon name="pencil" /> Edit the email
                  </NextLink>
                }
              />
              <div className="growth-draft-email">
                <EmailThumb document={campaign.document} subject={campaign.subject} companyAccent={design.companyAccent} />
                <span className="growth-stack-tight">
                  <strong>{campaign.subject || "No subject yet"}</strong>
                  <span className="growth-muted">{campaign.document.settings.preheader || "No preview line"}</span>
                </span>
              </div>
            </section>
            <AudienceChooser
              id={id}
              topics={allTopics.filter((t) => !t.archivedAt).map((t) => ({ id: t.id, name: t.name, rule: t.rule }))}
              segments={segmentList}
              initial={{ topicId: campaign.topicId, audience: campaign.audience ?? "topic", segmentId: campaign.segmentId }}
              split={"error" in split ? null : split}
              refusal={"error" in split ? split.error : null}
              held={capped && check.reach ? `${figure(check.reach.heldBack.capped!)} of those are at the frequency cap, so they are not sent it if it goes now.` : null}
              save={saveAudienceAction.bind(null, id)}
            />
            {check.frequencyCap || campaign.pastCap ? (
              <PastCapSwitch
                value={campaign.pastCap}
                cap={
                  check.frequencyCap
                    ? `${check.frequencyCap.emails} ${check.frequencyCap.emails === 1 ? "email" : "emails"} in ${check.frequencyCap.days} ${check.frequencyCap.days === 1 ? "day" : "days"}`
                    : null
                }
                save={setCampaignPastCapAction.bind(null, id)}
              />
            ) : null}
            <section className="growth-emails-sec" aria-label="Who it comes from">
              <SectionHead
                title="Who it comes from"
                actions={
                  <Link asChild>
                    <NextLink href="/settings/sending">Senders and domains</NextLink>
                  </Link>
                }
              />
              <SenderPicker value={campaign.senderId} senders={live} save={setCampaignSenderAction.bind(null, id)} />
              {check.sender && status ? (
                <p className="growth-check-line">
                  <Chip size="sm" tone={status.tone}>
                    {status.label}
                  </Chip>{" "}
                  <span className="growth-muted">
                    {check.sender.domain}
                    {check.sender.domainStatus === "passing" ? " passes its SPF, DKIM and DMARC checks." : " does not pass its checks yet: mail from it may go to at most 100 people."}
                  </span>
                </p>
              ) : null}
              <TestToMe
                send={sendCampaignTestAction.bind(null, id, {})}
                disabled={!check.mailOn || !campaign.senderId}
                reason={!check.mailOn ? MAIL_OFF : !campaign.senderId ? "Choose who it comes from first." : `It goes to ${user.email} alone.`}
              />
            </section>
            <TestVersions
              id={id}
              subjectA={campaign.subject}
              test={campaign.subjectTest}
              receive={receive}
              minGroup={TEST_LIMITS.minGroup}
              save={setCampaignTestAction.bind(null, id)}
              senders={live}
              senderA={campaign.senderId}
              versions={versions}
              companyAccent={design.companyAccent}
            />
            {languageRows.length ? (
              <CampaignLanguages
                id={id}
                rows={languageRows}
                line={spoken}
                studio={studio}
                start={startCampaignTranslationAction.bind(null, id)}
                remove={removeCampaignTranslationAction.bind(null, id)}
              />
            ) : null}
            <ArchiveSendCard db={db} campaign={campaign} />
          </>
        }
        side={
          <>
            <SendHour
              timing={campaign.sendTiming}
              windowHours={campaign.sendWindowHours}
              withTest={Boolean(campaign.subjectTest)}
              audienceHour={hour === null ? null : `${String(hour).padStart(2, "0")}:00 UTC`}
              save={setSendTimingAction.bind(null, id)}
            />
            <SpamCard
              result={spam[0]!.result}
              fixAt={spamFix("a")}
              versions={spam.length > 1 ? spam.map((v) => ({ label: `Version ${v.key.toUpperCase()}`, result: v.result, fixAt: spamFix(v.key) })) : undefined}
            />
            {worth.length ? (
              <section className="growth-emails-sec" aria-label="Worth a look">
                <SectionHead title="Worth a look" />
                <ul className="growth-notes">
                  {worth.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              </section>
            ) : null}
            <WhoSeesWhatCard conditions={check.conditions} words={conditionWords} />
          </>
        }
        footSummary={
          <>
            <Icon name="users" />
            {check.audience ? `${reached.who.replace(/^a/, "A")}: ${audienceWords(campaign)}. ${messages(check.allowance.limit)} a day, ${figure(check.allowance.left)} left today.` : "Choose a topic first"}
          </>
        }
      />
      <AudienceGroup campaign={campaign} query={query} />
    </>
  );
}

/**
 * Only this page's words are narrowed (the spam check's sentences are on its own card, and a translation's
 * repeats are left out); the tools get the whole list (`checkCampaign`).
 */
function worthALook(advice: readonly string[]): string[] {
  const SPAM = "Spam check: ";
  // "French: Spam check: X" reads as "Spam check: X"; "Version B: X" as "X".
  const bare = (a: string) => a.replace(/^Version [A-C]: /, "").replace(/^(?!Spam check: )[A-Z][a-z]+(?: \([^)]*\))?: (?=Spam check: )/, "");
  const said = new Set<string>();
  const out: string[] = [];
  for (const a of advice) {
    if (a.startsWith(SPAM) || /^Version [A-C]: Spam check: /.test(a)) {
      said.add(a.replace(/^Version [A-C]: /, ""));
      continue;
    }
    const key = bare(a);
    if (said.has(key)) continue;
    said.add(key);
    out.push(a);
  }
  return out;
}
