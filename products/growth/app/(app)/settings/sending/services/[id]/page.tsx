import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { Facts, SuiteManagedRow } from "@/packages/brand/react/Frame";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TimesIn } from "@/components/shell/TimesIn";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { ActivityLog } from "@/packages/brand/react/ActivityLog";
import { ServiceChips } from "@/components/delivery/ServiceChips";
import { ActionButton, ChangeConnection, RemoveService, ServiceRowActions } from "@/components/delivery/ServiceControls";
import { ServiceName } from "@/components/settings/ServiceName";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { figure } from "@/lib/audience/words";
import { requireManagerPageUser } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { getServiceRow } from "@/lib/delivery/router";
import { listServiceRows, replacingWords } from "@/lib/delivery/services";
import { serviceActivity, serviceView } from "@/lib/delivery/views";
import { KIND_WORDS, regionName } from "@/lib/delivery/words";
import { deliveryWords } from "@/lib/audit/words/delivery";
import { DomainChecks } from "../../../sending/DomainChecks";
import { ServiceDomainControls } from "@/components/delivery/ServiceDomainControls";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { serviceDomains } from "@/lib/delivery/domains";
import { DOMAIN_STATUS_COPY } from "@/lib/mail/words";
import { Steps } from "@/packages/brand/react/Navigation";
import { CopyRow } from "@/packages/brand/react/Frame";
import { ReportsSetup } from "@/components/delivery/ReportsSetup";
import { postmarkAddressHidden, reportAddress, reportsView, suiteReportAddress } from "@/lib/delivery/reports/setup";
import { NewCredentials } from "@/components/delivery/CredentialsOnce";
import { bounceMailboxSet, REPORT_STEPS, REPORTS_ABOUT, weekWords } from "@/lib/delivery/reports/words";
import { newReportsCredentialsAction, setReportsAction, changeConnectionAction, checkServiceAction, checkServiceDomainAction, chooseServiceAction, removeServiceAction, stopUsingServiceAction, testServiceAction } from "../actions";

export const metadata: Metadata = { title: "Mail service" };
export const dynamic = "force-dynamic";

const yesNo = (v: unknown) => (v === true ? "Yes" : v === false ? "No" : "Not known");

/**
 * Foxden's own mail service is set in Foxden Admin (or this server's settings), so it has no Change and no
 * Remove.
 */
export default async function ServicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireManagerPageUser();
  const { id } = await params;
  const db = getDb();
  const row = await getServiceRow(db, id);
  if (!row || row.archivedAt) notFound();
  const s = serviceView(row);
  const rows = await listServiceRows(db);
  const recent = await serviceActivity(db, id, new Date(Date.now() - 30 * 86_400_000));
  const domains = await serviceDomains(db, id);
  const reports = await reportsView(db, row);
  const postmark = reports.source === "postmark" ? postmarkAddressHidden(row) : null;
  const mailboxSet = await bounceMailboxSet(db);
  const f = s.facts;
  const quota = typeof f.quota_24h === "number" ? f.quota_24h : null;
  const used = typeof f.sent_24h === "number" ? f.sent_24h : null;

  const facts =
    row.kind === "ses"
      ? [
          { label: "Kind", value: KIND_WORDS.ses },
          { label: "Region", value: `${regionName(row.settings.region)} (${row.settings.region})` },
          { label: "Configuration set", value: row.settings.configuration_set ?? "" },
          { label: "Health", value: typeof f.health === "string" ? f.health.charAt(0) + f.health.slice(1).toLowerCase() : "Not known" },
          { label: "In the sandbox", value: yesNo(f.sandbox) },
          { label: "Most a second", value: s.maxRate ? figure(s.maxRate) : "Not known" },
          ...(quota !== null && used !== null
            ? [
                {
                  label: "Amazon's count today",
                  value: (
                    <span className="growth-stack-tight">
                      {`${figure(used)} of ${figure(quota)}`}
                      <Meter inline value={used} max={Math.max(1, quota)} tone="accent" label={`Amazon's count today: ${figure(used)} of ${figure(quota)}`} />
                    </span>
                  ),
                },
              ]
            : []),
        ]
      : row.kind === "postmark"
        ? [
            { label: "Kind", value: KIND_WORDS.postmark },
            { label: "Server", value: typeof f.server === "string" ? f.server : "Not known" },
            { label: "Message stream", value: `${row.settings.stream ?? ""}${typeof f.stream_type === "string" ? `, ${f.stream_type}` : ""}` },
            { label: "Unsubscribe handling", value: f.unsubscribe === "Custom" ? "Yours (Custom)" : f.unsubscribe === "Postmark" ? "Postmark's own" : "Not known" },
          ]
        : row.kind === "smtp"
          ? [
              { label: "Kind", value: KIND_WORDS.smtp },
              { label: "Host", value: `${row.settings.host ?? ""}:${row.settings.port ?? ""}` },
              { label: "Security", value: row.settings.security === "tls" ? "TLS" : "STARTTLS" },
              { label: "User", value: row.settings.user ?? "" },
            ]
          : [];

  return (
    <SettingsFrame user={user} current="sending" title={s.name}>
      <SettingsSection titleHidden title={s.name} description={<ServiceName service={s.kind} fallback="mail">{`${s.kindLine}${s.practice ? ", a practice service: it sends nothing" : ""}`}</ServiceName>} actions={<ServiceChips view={s} />}>
        <div className="growth-stack">
          {s.stateWords ? <p className="growth-muted">{s.stateWords}</p> : null}
          <div className="growth-actions">
            <ActionButton action={checkServiceAction.bind(null, id)} label="Check now" pending="Checking…" icon="refresh-cw" />
            <ActionButton action={testServiceAction.bind(null, id)} label="Send me a test" pending="Sending…" icon="plane" />
            <ServiceRowActions
              menu={{
                name: s.name,
                use: s.use,
                suite: s.suite,
                replacesMain: replacingWords(rows, id, "main"),
                replacesFallback: replacingWords(rows, id, "fallback"),
                makeMain: chooseServiceAction.bind(null, id, "main"),
                makeFallback: chooseServiceAction.bind(null, id, "fallback"),
                stop: stopUsingServiceAction.bind(null, id),
                check: checkServiceAction.bind(null, id),
                test: testServiceAction.bind(null, id),
                remove: removeServiceAction.bind(null, id),
              }}
            />
            {row.kind !== "suite" && !row.use ? <RemoveService name={s.name} run={removeServiceAction.bind(null, id)} /> : null}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Connection"
        description={s.checkedAt ? undefined : `${HEAD.name} has not checked it yet.`}
        actions={
          row.kind !== "suite" ? <ChangeConnection action={changeConnectionAction.bind(null, id)} kind={row.kind} name={row.name} settings={row.settings} practice={row.practice} /> : undefined
        }
      >
        {row.kind === "suite" ? (
          s.setInAdmin ? (
            <SuiteManagedRow label="Foxden's mail service" value={s.kindLine} href={s.setInAdmin} hint="Set in Foxden Admin, on Server, Connections, for every app." />
          ) : (
            <Facts items={[{ label: "Foxden's mail service", value: s.kindLine }, { label: "Where it is set", value: `This server's settings for ${HEAD.name}: whoever looks after the server sets them.` }]} />
          )
        ) : (
          <Facts columns={1} items={[...facts, ...(s.checkedAt ? [{ label: "Checked", value: <LocalTime at={s.checkedAt.toISOString()} format="relative" /> }] : [])]} />
        )}
      </SettingsSection>

      <SettingsSection title="Reports" description={REPORTS_ABOUT[reports.source ?? "none"]}>
        <div className="growth-stack">
          <Facts
            columns={1}
            items={[
              ...(reports.source === "ses" ? [{ label: "Confirmed", value: reports.confirmedAt ? <LocalTime at={reports.confirmedAt.toISOString()} format="datetime" /> : "Not yet: subscribe the address to the topic" }] : []),
              { label: "Last report", value: reports.lastReportAt ? <LocalTime at={reports.lastReportAt.toISOString()} format="relative" /> : "None yet" },
              { label: "Last 7 days", value: weekWords(reports.week) },
            ]}
          />

          {row.kind === "postmark" && f.unsubscribe === "Postmark" ? (
            <Alert tone="info" role="note" live="off">
              Postmark adds its own unsubscribe link and header to every email through this stream. A reader who uses it is unsubscribed from everything you send through Postmark, and {HEAD.name} puts them on the do-not-mail list when Postmark tells it. Ask Postmark to switch the stream to your own handling (Custom) to keep one unsubscribe link.
              {row.reportsSettings.subscription_seen_at ? null : " Until its Subscription change webhook has come once, that step is missing."}
            </Alert>
          ) : null}
          <MoreAbout title="How its reports reach this server" open={!reports.lastReportAt}>
            <div className="growth-stack">
          {reports.source && REPORT_STEPS[reports.source] ? <Steps orientation="vertical" items={REPORT_STEPS[reports.source]!.map((label) => ({ label, status: "upcoming" as const }))} /> : null}
          {reports.source === "resend" ? (
            <CopyRow label="Report address" value={suiteReportAddress()} hint={`Resend sends its reports to ${HEAD.name}'s own address; this server holds its signing secret.`} />
          ) : reports.source === "postmark" ? (
            postmark ? (
              <>
                <Facts items={[{ label: "Webhook address", value: postmark }]} />
                <p className="growth-muted">Its password was shown once, when it was made. If it is lost, make new credentials: the old ones stop at once.</p>
                <div className="growth-actions">
                  <NewCredentials action={newReportsCredentialsAction.bind(null, id)} />
                </div>
              </>
            ) : null
          ) : reports.source === "ses" || reports.source === "sendgrid" ? (
            <CopyRow label="Report address" value={reportAddress(id)} hint={reports.source === "ses" ? "Subscribe it to the topic over HTTPS, with raw message delivery off." : "Post SendGrid's events here."} />
          ) : null}
          {row.kind === "suite" && reports.source === "resend" ? null : (
            <ReportsSetup
              action={setReportsAction.bind(null, id)}
              kind={row.kind}
              reports={row.reports}
              topicArn={row.reportsSettings.topic_arn ?? null}
              configurationSet={row.reportsSettings.configuration_set ?? null}
              stream={row.reportsSettings.stream ?? null}
              hasCredentials={Boolean(postmark)}
              mailboxSet={mailboxSet}
            />
          )}
            </div>
          </MoreAbout>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Domains on this service"
        description={
          s.use === "main"
            ? "Each domain your mail comes from, as this service sees it. Every send reads these."
            : `Each domain your mail comes from, as this service sees it. It can become the main only once every domain your senders use passes here.`
        }
      >
        {domains.length === 0 ? (
          <EmptyState
            bare
            headingLevel={3}
            title="No sending domain yet"
            hint="Each domain your mail comes from shows here once it is added on Sending."
            action={
              <NextLink className={buttonClass({ variant: "secondary" })} href="/settings/sending">
                Sending
              </NextLink>
            }
          />
        ) : (
          <SettingItems label="Domains on this service">
            {domains.map((d) => (
              <SettingItem
                key={d.id}
                title={d.domain}
                sub={d.checkedAt ? <>Checked <LocalTime at={d.checkedAt.toISOString()} format="relative" /></> : "Not checked on this service yet"}
                aside={<Chip size="sm" tone={DOMAIN_STATUS_COPY[d.status].tone}>{DOMAIN_STATUS_COPY[d.status].label}</Chip>}
                actions={<ServiceDomainControls domain={d.domain} service={s.name} check={checkServiceDomainAction.bind(null, id, d.id)} askSelector={row.kind === "postmark" || row.kind === "smtp"} selector={d.dkimSelector} />}
              >
                {d.checks ? <DomainChecks checks={d.checks} /> : <p className="growth-muted">Press Check again to see what {s.name} needs for it.</p>}
              </SettingItem>
            ))}
          </SettingItems>
        )}
      </SettingsSection>

      <SettingsSection title="Recent" description="What happened to it in the last 30 days, newest first.">
        <ActivityLog
          embedded
          caption="Recent"
          switchKey="swift.email.service.recent.view"
          layout="fixed"
          zone={false}
          showWho={false}
          headings={{ what: "What", when: "When" }}
          entries={recent.map((e, i) => ({
            id: `${e.at.toISOString()}-${i}`,
            at: e.at,
            who: { name: HEAD.name, kind: "machine" },
            what: deliveryWords[e.action]?.({ action: e.action, target: null, meta: e.meta as Record<string, string | number | boolean | null> }) ?? e.action,
          }))}
          empty={{ title: "Nothing yet", hint: "Checks, rests and changes show here." }}
        />
        <TimesIn />
      </SettingsSection>

    </SettingsFrame>
  );
}
