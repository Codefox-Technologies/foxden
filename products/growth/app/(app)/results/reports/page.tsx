import type { Metadata } from "next";
import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { archiveReportAction } from "@/components/reports/actions";
import { ReportMenu } from "@/components/reports/ReportMenu";
import { createReportAction } from "@/components/analytics/reports/actions";
import { MailsTable } from "@/components/analytics/reports/MailsTable";
import { ReportDialog } from "@/components/analytics/reports/ReportDialog";
import { createShareAction } from "@/components/analytics/share/actions";
import { LinksTable } from "@/components/analytics/share/LinksTable";
import { ShareDialog } from "@/components/analytics/share/ShareDialog";
import { WaitingForYou } from "@/components/outward/WaitingForYou";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingForPeople } from "@/lib/outward/registry";
import { datasetOf } from "@/lib/reports/datasets";
import { listReports, mayChangeReport } from "@/lib/reports/reports";
import { groupWords } from "@/lib/reports/view";
import { newReportDefaults, reportChoices } from "@/lib/results-reports/choices";
import { listReports as listMails } from "@/lib/results-reports/reports";
import { newShareDefaults, shareChoices } from "@/lib/results-share/choices";
import { listShares } from "@/lib/results-share/shares";
import "@/components/reports/reports.css";
import "@/components/results/results.css";
import "@/components/results/revenue/revenue.css";

export const metadata: Metadata = { title: "Reports" };
export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const user = await requirePageUser();
  const db = getDb();
  const [list, links, mails, choices, mailChoices, linkAsks, mailAsks] = await Promise.all([
    listReports(db, user),
    listShares(db),
    listMails(db),
    shareChoices(db, user),
    reportChoices(db, user),
    waitingForPeople(db, user, "results_share"),
    waitingForPeople(db, user, "results_report"),
  ]);
  const newButton = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/results/reports/new">
      New report
    </NextLink>
  );
  return (
    <>
      <PageHead title="Reports" description="Saved questions about your figures, answered again for any period." actions={
          <span className="growth-results-actions">
            <ReportDialog make={createReportAction} defaults={newReportDefaults("", ["traffic", "pages", "sources"])} {...mailChoices} label="New email" />
            <ShareDialog make={createShareAction} defaults={newShareDefaults("", ["traffic", "pages"])} {...choices} label="New link" />
            {list.length ? newButton : null}
          </span>
        }
      />
      <PageBody>
        <div className="growth-stack">
          <WaitingForYou items={[...linkAsks, ...mailAsks]} keyHint />
          {!list.length ? (
            <EmptyState title="No report yet" hint="Choose a dataset, group it, and save the question: it answers again for any period you open it with." action={newButton} />
          ) : (
            <Table caption="Saved reports" embedded stack="line">
              <THead>
                <Tr>
                  <Th>Report</Th>
                  <Th>Dataset</Th>
                  <Th>What it shows</Th>
                  <Th>
                    <span className="fx-visually-hidden">Actions</span>
                  </Th>
                </Tr>
              </THead>
              <TBody>
                {list.map((r) => {
                  const d = datasetOf(r.dataset);
                  const mine = mayChangeReport(user, r);
                  return (
                    <Tr key={r.id}>
                      <Td>
                        <span className="growth-reports-name">
                          <span className="growth-reports-title">
                            <Link asChild>
                              <NextLink href={`/results/reports/${r.id}`}>{r.name}</NextLink>
                            </Link>
                            {r.ownerId === null ? null : <Chip tone="quiet">Yours alone</Chip>}
                          </span>
                          {r.description ? <span className="growth-muted">{r.description}</span> : null}
                        </span>
                      </Td>
                      <Td>{d?.name ?? r.dataset}</Td>
                      <Td>{d && r.groupBy.length ? `By ${r.groupBy.map((g) => (g === "day" || g === "week" || g === "month" ? g : groupWords(d, g).toLowerCase())).join(", then ")}` : "Every row"}</Td>
                      <Td end>
                        <ReportMenu
                          name={r.name}
                          openHref={`/results/reports/${r.id}`}
                          editHref={mine ? `/results/reports/${r.id}?edit=1` : null}
                          archive={mine ? archiveReportAction.bind(null, r.id) : null}
                        />
                      </Td>
                    </Tr>
                  );
                })}
              </TBody>
            </Table>
          )}
          {links.length ? (
            <section className="growth-results-section" aria-labelledby="links">
              <SectionHead id="links" title="Links" count={links.length} aside="Read-only pages anyone with the link opens" />
              <LinksTable rows={links} choices={choices} user={user} />
            </section>
          ) : null}
          {mails.length ? (
            <section className="growth-results-section" aria-labelledby="mails">
              <SectionHead id="mails" title="Emails" count={mails.length} aside="The figures on a schedule" />
              <MailsTable rows={mails} user={user} />
            </section>
          ) : null}
        </div>
      </PageBody>
    </>
  );
}
