import type { Metadata } from "next";
import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { CopyRow } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { RestingAlert } from "@/components/delivery/RestingAlert";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { figure } from "@/lib/audience/words";
import { arrivalView, type ArrivalDomain } from "@/lib/delivery/arrival";
import { ARRIVAL_PAGE_WORDS, VERDICT_WORDS } from "@/lib/delivery/arrival-words";
import { HEAD } from "@/lib/brand/head";
import { heldBack, frequencyCap } from "@/lib/campaigns/cap";
import { PACE, PAUSE_SAMPLE, sendingLimits } from "@/lib/campaigns/limits";
import { percentOf } from "@/lib/campaigns/words";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { ADDRESS_LINES, ADDRESS_MAX, ownCompanyAddress, refuseWithoutAddress } from "@/lib/company/address";
import { COMPANY_NAME_MAX, ownCompanyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { MAIL_OFF } from "@/lib/email/transport";
import { listDomains } from "@/lib/mail/domains";
import { listSenders, mayCarry, senderUses } from "@/lib/mail/senders";
import { sendingStatus } from "@/lib/mail/status";
import { CONFIRMATION_LIMIT, DAILY_LIMIT, DOMAIN_STATUS_COPY, messages, senderUsesWords, SUBDOMAIN_ADVICE, UNCHECKED_RECIPIENTS } from "@/lib/mail/words";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { workspaceAdminUrl, workspaceProfile } from "@/lib/settings/workspace";
import { getTracking } from "@/lib/tracking/setting";
import { COUNT_OPENS_COPY, TRACKING_COPY } from "@/lib/tracking/words";
import {
  addDomainAction,
  archiveSenderAction,
  checkDomainAction,
  createSenderAction,
  removeDomainAction,
  saveAddressAction,
  saveCompanyNameAction,
  setDailyLimitAction,
  setFrequencyCapAction,
  sendTestAction,
  setDomainRampAction,
  setSendingLimitsAction,
  setTrackingAction,
  setDefaultSenderAction,
  updateSenderAction,
} from "./actions";
import { MailServices } from "./MailServices";
import { CompanyNameForm } from "./CompanyNameForm";
import { DomainChecks } from "./DomainChecks";
import { PostalAddress } from "./PostalAddress";
import { AddDomain, AddSender, CampaignPace, DailyLimit, DomainActions, FrequencyCapSetting, SenderRowActions, TrackingSetting } from "./SendingForms";

export const metadata: Metadata = { title: "Sending" };
export const dynamic = "force-dynamic";

/**
 * Workspace, Sending: who Growth's mail comes from. The sending domains, each with whether its mail will arrive and
 * the exact record to add where one is missing, the senders, the postal address and the limits. Anyone who can use
 * Growth reads it and checks a domain again; adding and changing are a manager's, and so are the mail services at its foot. With no mail service, it says so first.
 */
export default async function SendingPage() {
  const user = await requirePageUser();
  const db = getDb();
  const [status, domains, senders, own, profile, pace, tracking, refuse, cap, held, arrival] = await Promise.all([
    sendingStatus(db),
    listDomains(db),
    listSenders(db),
    ownCompanyAddress(db),
    workspaceProfile(),
    sendingLimits(db),
    getTracking(db),
    refuseWithoutAddress(db),
    frequencyCap(db),
    heldBack(db),
    arrivalView(db),
  ]);
  const manager = canManage(user);
  // The address is Foxden Admin's while connected; the one kept here stays in use until Admin has one.
  const address = profile?.postalAddress ?? own;
  const adminPage = workspaceAdminUrl();
  const ownServer = status.mail.provider === "smtp" || status.mail.provider === "none";
  const domainNames = domains.map((d) => d.domain);
  // What a change to each sender reaches: mail a person let go, or is asked to, that reads it when it goes.
  const reaches = manager ? new Map(await Promise.all(senders.map(async (s) => [s.id, senderUsesWords(await senderUses(db, s.id))] as const))) : new Map<string, string | null>();
  const { allowance, confirmations } = status;
  const arrives = new Map(arrival.map((d) => [d.domainId, d]));

  return (
    <SettingsFrame user={user} current="sending">
      {/* A service nobody has set up yet is not resting: the alert below says what is missing. */}
      {status.mailOn && status.services.resting.find((r) => r.id === status.services.main?.id) ? (
        <RestingAlert
          main={{ ...status.services.resting.find((r) => r.id === status.services.main?.id)!, restCause: status.services.restCause, restingUntil: status.services.resting.find((r) => r.id === status.services.main?.id)!.until, since: status.services.restingSince }}
          fallback={status.services.fallback ? { name: status.services.fallback.name, usable: status.services.fallback.state === "ready" || status.services.fallback.state === "unchecked" } : null}
          link={manager}
        />
      ) : null}
      {!status.mailOn && (
        <Alert tone="warning" title="No mail is sent from this server yet" role="note">
          {MAIL_OFF} You can still add your domains and senders, so they are ready.{" "}
          {status.setInAdmin ? (
            <>
              The mail service is set in{" "}
              <Link href={status.setInAdmin} target="_blank" rel="noreferrer">
                Foxden Admin
              </Link>
              , for every app.
            </>
          ) : manager ? (
            <Link asChild>
              <NextLink href="#services">Choose one below.</NextLink>
            </Link>
          ) : (
            "Whoever looks after the server sets it up."
          )}
        </Alert>
      )}

      <SettingsSection
        id="domains"
        title="Sending domains"
        description={SUBDOMAIN_ADVICE}
        actions={manager && domains.length > 0 ? <AddDomain action={addDomainAction} askSelector={ownServer} primary={false} /> : undefined}
      >
        {domains.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="No sending domain yet"
            hint={
              manager
                ? `Add the domain your marketing mail will come from. ${HEAD.name} checks its SPF, DKIM and DMARC records and says what to add.`
                : `A person who can manage ${HEAD.name} adds the domain your marketing mail comes from.`
            }
            action={manager ? <AddDomain action={addDomainAction} askSelector={ownServer} primary /> : undefined}
          />
        ) : (
          <SettingItems label="Sending domains">
            {domains.map((d) => (
              <SettingItem
                key={d.id}
                title={d.domain}
                sub={
                  d.checkedAt ? (
                    <>
                      Checked <LocalTime at={d.checkedAt.toISOString()} format="relative" />
                      {d.senders > 0 ? `, ${d.senders === 1 ? "1 sender" : `${d.senders} senders`}` : ", no sender yet"}
                    </>
                  ) : (
                    "Not checked yet"
                  )
                }
                aside={<Chip tone={DOMAIN_STATUS_COPY[d.status].tone}>{DOMAIN_STATUS_COPY[d.status].label}</Chip>}
                actions={
                  <DomainActions
                    domain={d.domain}
                    check={checkDomainAction.bind(null, d.id)}
                    remove={removeDomainAction.bind(null, d.id)}
                    canManage={manager}
                    askSelector={ownServer}
                    selector={d.dkimSelector}
                    slowStart={{ on: arrives.get(d.id)?.today.rampOn ?? true, set: setDomainRampAction.bind(null, d.id) }}
                  />
                }
              >
                <Arrives d={arrives.get(d.id)} />
                {d.checks ? <DomainChecks checks={d.checks} /> : <p className="growth-muted">{HEAD.name} has not checked this domain yet. Press Check again.</p>}
              </SettingItem>
            ))}
          </SettingItems>
        )}
      </SettingsSection>

      <SettingsSection
        id="senders"
        title="Senders"
        description={`Who your mail comes from, and where replies go. On a domain that does not pass, a sender mails at most ${UNCHECKED_RECIPIENTS} people.`}
        actions={manager && senders.length > 0 ? <AddSender action={createSenderAction} domains={domainNames} primary={false} /> : undefined}
      >
        {senders.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="No sender yet"
            hint={
              domains.length === 0
                ? "Add a sending domain first: a sender's address is on one."
                : manager
                  ? "Add who your mail comes from: a name, and an address on one of your domains."
                  : `A person who can manage ${HEAD.name} adds who your mail comes from.`
            }
            action={manager && domains.length > 0 ? <AddSender action={createSenderAction} domains={domainNames} primary /> : undefined}
          />
        ) : (
          <Table embedded caption="Senders" layout="fixed" stack>
            <THead>
              <Tr>
                <Th>Sender</Th>
                <Th width={260}>Replies go to</Th>
                <Th width={150}>Its domain</Th>
                <Th width={64}>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {senders.map((s) => {
                const warning = mayCarry(s, UNCHECKED_RECIPIENTS + 1);
                return (
                  <Tr key={s.id}>
                    <Td>
                      <IdentCell
                        title={
                          <span className="growth-chips">
                            {s.name}
                            {s.isDefault && (
                              <Chip size="sm" tone="accent">
                                Default
                              </Chip>
                            )}
                          </span>
                        }
                        sub={s.email}
                      />
                    </Td>
                    <Td label="Replies go to">{s.replyTo ?? <span className="growth-muted">The From address</span>}</Td>
                    <Td label="Its domain">
                      <div className="growth-stack-tight">
                        <span title={s.domain}>
                          <Chip size="sm" tone={DOMAIN_STATUS_COPY[s.domainStatus].tone}>
                            {DOMAIN_STATUS_COPY[s.domainStatus].label}
                          </Chip>
                        </span>
                        {warning && <span className="growth-muted">At most {UNCHECKED_RECIPIENTS} people a send until the domain passes.</span>}
                      </div>
                    </Td>
                    <Td end>
                      <SenderRowActions
                        sender={{ name: s.name, email: s.email, replyTo: s.replyTo }}
                        test={sendTestAction.bind(null, s.id)}
                        testOff={!status.mailOn ? MAIL_OFF : mayCarry(s, "self")}
                        testTo={user.email}
                        domains={domainNames}
                        canManage={manager}
                        isDefault={s.isDefault}
                        reaches={reaches.get(s.id) ?? null}
                        edit={updateSenderAction.bind(null, s.id)}
                        makeDefault={setDefaultSenderAction.bind(null, s.id)}
                        archive={archiveSenderAction.bind(null, s.id)}
                      />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
      </SettingsSection>

      {/* The company's name, on a Growth running alone: connected, Foxden Admin holds it for every app. */}
      {manager && !settingsInAdmin().company ? (
        <SettingsSection id="company" title="Company name">
          <CompanyNameForm name={(await ownCompanyName(db)) ?? ""} max={COMPANY_NAME_MAX} action={saveCompanyNameAction} />
        </SettingsSection>
      ) : null}

      <SettingsSection
        id="postal-address"
        title="Postal address"
        description="Printed in the footer of every marketing email."
      >
        <PostalAddress address={address ?? ""} refuse={refuse} canChange={manager} max={ADDRESS_MAX} lines={ADDRESS_LINES} action={saveAddressAction} admin={adminPage ? { href: adminPage, kept: !profile?.postalAddress && Boolean(own) } : null} />
      </SettingsSection>

      <SettingsSection id="limits" title="Limits and rules" description="How much goes out, and how often.">
        <SettingItems label="Limits and rules">
          <SettingItem
            id="daily-limit"
            title="Daily limit"
            sub={
              <>
                {messages(allowance.limit)} a day, counted afresh at <LocalTime at={allowance.resetsAt} format="time" />. Sign-up confirmations: {figure(confirmations.used)} of{" "}
                {figure(confirmations.limit)} sent today.
              </>
            }
            actions={manager ? <DailyLimit action={setDailyLimitAction} limit={allowance.limit} max={DAILY_LIMIT.max} confirmations={confirmations.limit} confirmationsMax={CONFIRMATION_LIMIT.max} /> : undefined}
          >
            <Meter
              label="Sent today"
              value={allowance.used}
              max={allowance.limit}
              high={Math.round(allowance.limit * 0.9)}
              optimum={0}
              aria-valuetext={`${figure(allowance.used)} of ${figure(allowance.limit)}`}
            />
          </SettingItem>
          <SettingItem
            id="pace"
            title="Email pace"
            sub={`${figure(pace.ratePerSecond)} ${pace.ratePerSecond === 1 ? "message" : "messages"} a second. Pauses past ${percentOf(pace.bounceBp)} hard bounces or ${percentOf(pace.complaintBp)} complaints, after the first ${figure(PAUSE_SAMPLE)}.`}
            actions={manager ? <CampaignPace action={setSendingLimitsAction} rate={pace.ratePerSecond} bounce={pace.bounceBp / 100} complaint={pace.complaintBp / 100} max={PACE.max} softInRow={pace.softBouncesInRow} /> : undefined}
          />
          <SettingItem
            id="frequency-cap"
            title="How often one person hears from you"
            sub={
              cap
                ? `No more than ${cap.emails === 1 ? "1 email" : `${figure(cap.emails)} emails`} in ${cap.days === 1 ? "1 day" : `${figure(cap.days)} days`}. Held back in the last 30 days: ${
                    held.emails ? `${held.emails === 1 ? "1 email" : `${figure(held.emails)} emails`} to ${held.people === 1 ? "1 person" : `${figure(held.people)} people`}` : "none"
                  }.`
                : "Every email goes to everyone it is for, however many they had this week."
            }
            aside={<Chip tone={cap ? "success" : "neutral"}>{cap ? "On" : "Off"}</Chip>}
            actions={manager ? <FrequencyCapSetting action={setFrequencyCapAction} emails={cap?.emails ?? null} days={cap?.days ?? null} /> : undefined}
          />
          <SettingItem
            id="opens-and-clicks"
            title={TRACKING_COPY.label}
            sub={`${tracking.on ? TRACKING_COPY.on : TRACKING_COPY.off} ${tracking.on ? `${COUNT_OPENS_COPY.label}: ${tracking.countOpens ? "on" : "off"}. ` : ""}Kept for: ${tracking.keepMonths === null ? TRACKING_COPY.keptFor(null) : tracking.keepMonths === 1 ? "1 month" : `${figure(tracking.keepMonths)} months`}.`}
            aside={<Chip tone={tracking.on ? "success" : "neutral"}>{tracking.on ? "On" : "Off"}</Chip>}
            actions={manager ? <TrackingSetting action={setTrackingAction} on={tracking.on} countOpens={tracking.countOpens} /> : undefined}
          >
            <p className="growth-muted" title={`${TRACKING_COPY.opensCaveat} ${TRACKING_COPY.providerReports}`}>
              Open counts are estimates.
            </p>
          </SettingItem>
        </SettingItems>
      </SettingsSection>
      {manager ? <MailServices /> : null}
    </SettingsFrame>
  );
}

/** Whether a domain's mail will arrive: the verdict and why, and the addresses that failed DMARC as it. */
function Arrives({ d }: { d: ArrivalDomain | undefined }) {
  if (!d) return null;
  const verdict = VERDICT_WORDS[d.verdict];
  return (
    <>
      <Alert tone={verdict.notice} title={verdict.label} role="note" live="off">
        {d.reasons.join(" ")} {d.reasons.includes(d.today.words) ? "" : d.today.words}
      </Alert>
      {d.failingSources.length > 0 ? (
        <Table embedded caption={ARRIVAL_PAGE_WORDS.failingCaption(d.domain)} captionVisible stack>
          <THead>
            <Tr>
              <Th>{ARRIVAL_PAGE_WORDS.address}</Th>
              <Th numeric width={160}>
                {ARRIVAL_PAGE_WORDS.messages}
              </Th>
            </Tr>
          </THead>
          <TBody>
            {d.failingSources.map((s) => (
              <Tr key={s.sourceIp}>
                <Td label={ARRIVAL_PAGE_WORDS.address}>{s.sourceIp}</Td>
                <Td label={ARRIVAL_PAGE_WORDS.messages} numeric>
                  {figure(s.messages)}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      ) : null}
      {d.reports.add.map((r) => (
        <div className="growth-record-add" key={`${r.type} ${r.name}`}>
          <CopyRow label={`${r.type} record name`} value={r.name} />
          {r.value ? <CopyRow label={`${r.type} record value`} value={r.value} /> : null}
        </div>
      ))}
    </>
  );
}
