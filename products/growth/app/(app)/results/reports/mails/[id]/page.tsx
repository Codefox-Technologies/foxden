import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { StateMark } from "@/components/moments/StateMark";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Person } from "@/packages/brand/react/Avatar";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { archiveReportAction, pauseReportAction, previewReportAction, removeRecipientAction, resumeReportAction, updateReportAction } from "@/components/analytics/reports/actions";
import { RecipientRemove, ReportArchiveButton, ReportPauseButton, ReportPreviewButton } from "@/components/analytics/reports/ReportControls";
import { MailAskCard } from "@/components/analytics/AskCards";
import { ReportDialog } from "@/components/analytics/reports/ReportDialog";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { HEAD } from "@/lib/brand/head";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import NextLink from "next/link";
import { reportChoices, reportDefaultsOf } from "@/lib/results-reports/choices";
import { deliveryProblem, decidesReport, listReports, maskAddress, reportAsked, reportSends, reportWaits } from "@/lib/results-reports/reports";
import { waitingWords } from "@/lib/outward/words";
import { periodKeyLabel, whenWords } from "@/lib/results-reports/schedule";
import { currentParts } from "@/lib/reports/riders";
import { REPORT_SECTION_WORDS, REPORT_STATE_WORDS, REPORT_WORDS, type ReportSection } from "@/lib/results-reports/words";
import "@/components/results/results.css";
import "@/components/results/revenue/revenue.css";

export const metadata: Metadata = { title: "Results email" };
export const dynamic = "force-dynamic";

const TONE = { on: "success", waiting: "warning", paused: "neutral", archived: "neutral" } as const;

/** Resume is a person's only. */
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const v = (await listReports(db, { archived: true })).find((x) => x.report.id === id);
  if (!v) notFound();
  const r = v.report;
  const [sends, choices, problem, riders] = await Promise.all([
    reportSends(db, id), reportChoices(db, user), deliveryProblem(db, r, v.recipients.filter((x) => !x.pending)), currentParts(db, r.reportIds),
  ]);
  const waits = reportWaits(r, v.recipients.some((x) => x.pending));
  const decide = decidesReport(user, reportAsked(r), v.recipients);
  const mayChange = canManage(user) || r.createdBy === user.id;
  const live = r.state !== "archived";
  const anyFailed = sends.some((x) => x.failed > 0);
  const anyPosts = sends.some((x) => x.posts > 0) || v.recipients.some((x) => x.kind === "destination");
  return (
    <>
      <PageHead
        composition="record"
        back={{ href: "/results/reports", label: "Reports" }}
        title={r.name}
        description={
          <span className="growth-actions">
            {waits && live ? <StateMark state="waiting" label={waitingWords(decide)} /> : <Chip tone={TONE[r.state]}>{REPORT_STATE_WORDS[r.state]}</Chip>}
            <span>
              {waits && live ? null : `${whenWords(r).charAt(0).toUpperCase()}${whenWords(r).slice(1)}. `}
              {r.nextAt ? (
                <>
                  {"Next "}
                  <LocalTime at={r.nextAt.toISOString()} tz={r.timeZone} zone={false} />
                  {", "}
                </>
              ) : null}
              {r.lastSentAt ? (
                <>
                  {r.nextAt ? "last sent " : "Last sent "}
                  <LocalTime at={r.lastSentAt.toISOString()} format="relative" />.
                </>
              ) : r.nextAt ? "never sent yet." : "Never sent."}
            </span>
          </span>
        }
        actions={
          live ? (
            <>
              {mayChange && user.kind !== "agent" ? <ReportArchiveButton name={r.name} archive={archiveReportAction.bind(null, id)} /> : null}
              {user.kind !== "agent" ? <ReportPauseButton pause={r.state === "on" ? pauseReportAction.bind(null, id) : null} resume={r.state === "paused" && !problem && r.releasedFingerprint !== null && decidesReport(user, r, v.recipients.filter((x) => !x.pending)) ? resumeReportAction.bind(null, id) : null} /> : null}
              {user.kind !== "agent" && choices.configured && choices.senders.length > 0 ? <ReportPreviewButton preview={previewReportAction.bind(null, id)} /> : null}
              {mayChange ? <ReportDialog make={updateReportAction.bind(null, id, r.fingerprint)} defaults={reportDefaultsOf(r)} {...choices} editing label="Change" /> : null}
            </>
          ) : undefined
        }
      />
      <PageBody>
        {live ? <MailAskCard db={db} user={user} id={id} /> : null}
        {live && !waits && (problem || !choices.configured) ? (
          <Alert tone="warning" title="Check delivery" action={<NextLink href="/settings/sending#services">Check services</NextLink>}>
            {problem?.error ?? "Only the active channels can receive this report while email is off."}
          </Alert>
        ) : null}
        {r.sentBackNote ? <Alert tone="info" title="Sent back">{r.sentBackNote}</Alert> : null}
        <div className="growth-stack growth-rv-page">
          {waits && live ? null : (
            <p className="growth-mail-holds">
              <span className="growth-muted">It holds </span>
              {[...r.sections.flatMap((s) => REPORT_SECTION_WORDS[s as ReportSection] ?? []), ...r.reportIds.map((rid) => riders.reports.get(rid)?.name ?? "A removed report")].join(", ") || "nothing now: its funnels were retired. Change it, or archive it"}.
            </p>
          )}
          <section className="growth-results-section" aria-labelledby="mail-to">
            <SectionHead id="mail-to" title="To" count={v.recipients.length} />
            <ul className="growth-rv-people">
              {v.recipients.map((x) => (
                <li key={x.id} className="growth-mail-recipient">
                  <Person
                    name={x.kind === "member" ? (x.name ?? "Someone") : x.kind === "address" ? maskAddress(x.address) : (x.destinationName ?? "A channel")}
                    detail={x.kind === "member" ? `Can use ${HEAD.place}` : x.kind === "address" ? "Outside address" : "Channel"}
                  />
                  {x.pending ? <StateMark state="waiting" label={waitingWords(decide)} /> : null}
                  {live && (mayChange || x.userId === user.id) ? <RecipientRemove run={removeRecipientAction.bind(null, id, x.id)} name={x.kind === "member" ? (x.name ?? "them") : x.kind === "address" ? maskAddress(x.address) : (x.destinationName ?? "the channel")} /> : null}
                </li>
              ))}
            </ul>
          </section>
            <section className="growth-results-section" aria-labelledby="mail-sends">
              <SectionHead id="mail-sends" title="Last sends" aside="The last ten" />
              {sends.length ? (
                    <Table caption="Last sends" embedded stack="line">
                      <THead>
                        <Tr>
                          <Th>Period</Th>
                          <Th>When</Th>
                          <Th numeric>Reached</Th>
                          {anyFailed ? <Th numeric>Failed</Th> : null}
                          {anyPosts ? <Th numeric>Channel posts</Th> : null}
                        </Tr>
                      </THead>
                      <TBody>
                        {sends.map((s) => (
                          <Tr key={s.periodKey}>
                            <Td>
                              <span className="growth-sharing-name">
                                <span>{periodKeyLabel(s.periodKey)}</span>
                                {s.state === "not_sent" ? <span className="growth-muted">{s.reason === "nothing_left" ? "Not sent: it holds nothing now" : `${REPORT_WORDS.notSent.charAt(0).toUpperCase()}${REPORT_WORDS.notSent.slice(1)}`}</span> : null}
                              </span>
                            </Td>
                            <Td label="When">
                              <span className="growth-rv-nowrap">
                                <LocalTime at={s.at.toISOString()} tz={r.timeZone} zone={false} />
                              </span>
                            </Td>
                            <Td label="Reached" numeric end>
                              {s.state === "not_sent" ? null : s.recipients}
                            </Td>
                            {anyFailed ? (
                              <Td label="Failed" numeric>
                                {s.failed}
                              </Td>
                            ) : null}
                            {anyPosts ? (
                              <Td label="Channel posts" numeric>
                                {s.posts}
                              </Td>
                            ) : null}
                          </Tr>
                        ))}
                      </TBody>
                    </Table>
              ) : (
                <EmptyState bare headingLevel={3} title="Nothing sent yet" hint="Each send shows here, with how many it reached and any that failed." />
              )}
            </section>
        </div>
      </PageBody>
    </>
  );
}
