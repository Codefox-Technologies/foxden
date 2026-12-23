import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { buttonClass, Card, Chip } from "@/packages/brand/react/controls";
import { Facts, SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Steps } from "@/packages/brand/react/Navigation";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { getImport, importName } from "@/lib/audience/imports";
import { BASE_FIELDS, FIELD_LABELS, ROW_REASON_COPY, type RowReason } from "@/lib/audience/lists";
import { listTopics } from "@/lib/audience/topics";
import { count, figure } from "@/lib/audience/words";
import { requirePageUser } from "@/lib/auth/require";
import { ownCompanyName } from "@/lib/company/name";
import { workspaceName } from "@/lib/settings/workspace";
import { getDb } from "@/lib/db/client";
import { IMPORT_STATE } from "../states";
import { discardImportAction, startImportAction } from "./actions";
import { MappingForm } from "./MappingForm";
import { PageHead } from "@/components/shell/PageHead";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import "@/components/audience/audience.css";

export const metadata: Metadata = { title: "Import" };
export const dynamic = "force-dynamic";

export default async function ImportPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const imp = await getImport(db, id, { problems: 50 });
  if (!imp) notFound();
  const topics = imp.state === "draft" ? await listTopics(db) : [];
  const name = importName(imp);
  const state = IMPORT_STATE[imp.state];
  const running = imp.state === "queued" || imp.state === "running";

  const skippedWords = Object.entries(imp.skippedReasons)
    .map(([reason, n]) => `${figure(n)} ${(ROW_REASON_COPY[reason as RowReason] ?? reason).toLowerCase()}`)
    .join(", ");
  const cameTo = [
    imp.added ? `${count(imp.added, "new contact", "new contacts")}${imp.subscribed ? ` (${imp.subscribed === imp.added ? "all" : figure(imp.subscribed)} subscribed to ${imp.topic?.name ?? "the topic"})` : ""}` : "",
    imp.updated ? `${figure(imp.updated)} already here and updated` : "",
    imp.unchanged ? `${figure(imp.unchanged)} already as the file says` : "",
    imp.suppressed ? `${figure(imp.suppressed)} brought in on the do-not-mail list` : "",
    imp.skipped ? `${figure(imp.skipped)} skipped` : imp.state === "failed" ? "" : "nothing skipped",
  ]
    .filter(Boolean)
    .join(", ") || "nothing brought in";

  const steps = [
    { label: "Upload", status: "done" as const },
    { label: "Check the columns", status: imp.state === "draft" ? ("current" as const) : ("done" as const) },
    { label: "Import", status: running ? ("current" as const) : imp.state === "draft" ? ("upcoming" as const) : ("done" as const) },
  ];

  return (
    <>
      <PageHead composition="workspace"
        back={{ href: "/contacts?import=1", label: "Import" }}
        title={imp.kind === "mailchimp" ? <span className="growth-title-mark"><ServiceMark service="mailchimp" size={24} />{name}</span> : name}
        description={`${imp.kind === "mailchimp" ? "" : imp.files.length > 1 ? `${imp.files.length} CSV files, ` : "A CSV file, "}${count(imp.totalRows, "row", "rows")}${imp.state === "draft" || running ? "." : `: ${cameTo}.`}`}
        state={<Chip tone={state.tone}>{state.label}</Chip>}
        actions={
          imp.state === "done" ? (
            <>
              <NextLink className={buttonClass({ variant: "secondary" })} href="/contacts?import=1">
                Import another list
              </NextLink>
              <NextLink className={buttonClass({ variant: "primary" })} href="/contacts?source=import">
                See the imported contacts
              </NextLink>
            </>
          ) : undefined
        }
      />
      <div className="growth-body">
        {imp.state === "draft" || running ? <Steps items={steps} /> : null}
        {imp.state === "draft" ? (
          <MappingForm
            kind={imp.kind}
            files={imp.files.map((f) => ({ name: f.name, rows: f.rows, headers: f.headers, part: f.part, preview: f.preview ?? [] }))}
            mapping={imp.mapping}
            fields={[
              ...BASE_FIELDS.map((f) => ({ value: f, label: FIELD_LABELS[f] })),
              ...topics.map((t) => ({ value: `topic:${t.id}`, label: `${t.name}: its state` })),
            ]}
            topics={topics.map((t) => ({ id: t.id, name: t.name }))}
            company={workspaceName((await ownCompanyName(db)) ?? "") || "you"}
            you={user.name}
            start={startImportAction.bind(null, id)}
            discard={discardImportAction.bind(null, id)}
          />
        ) : (
          <>
            {running ? (
              <Card>
                <CardHeader title="Importing" subtitle="You can leave this page: your bell says when it is done." ruled />
                <CardBody>
                  <Progress label="Rows read" value={imp.nextRow} max={Math.max(1, imp.totalRows)} showValue />
                </CardBody>
                <AutoRefresh everyMs={2000} />
              </Card>
            ) : null}
            {imp.state === "failed" ? (
              <Alert tone="danger" title="This import stopped">
                {imp.error}
              </Alert>
            ) : null}
            <section className="growth-stack">
              <SectionHead title="Where the list came from" />
              <Facts
                items={[
                  { label: "In their words", value: imp.sourceStatement ? <q>{imp.sourceStatement}</q> : "Not given" },
                  {
                    label: "Confirmed by",
                    value: imp.confirmedAt ? (
                      <>
                        {imp.confirmedByName ?? "A former member"}, that these people agreed to hear from you, <LocalTime at={imp.confirmedAt} format="datetime" />
                      </>
                    ) : (
                      "Not confirmed"
                    ),
                  },
                  { label: "Subscribed to", value: imp.topic?.name ?? "No topic" },
                  ...(imp.finishedAt ? [{ label: "Finished", value: <LocalTime at={imp.finishedAt} format="datetime" /> }] : []),
                ]}
              />
            </section>
            {/* Drawn only when there are some; a clean import says "nothing skipped" in its head. */}
            {imp.skipped > 0 || imp.problems.length > 0 ? (
              <section className="growth-stack">
                <SectionHead
                  title="Rows it could not take"
                  count={figure(imp.skipped)}
                  aside={Object.keys(imp.skippedReasons).length > 1 ? skippedWords : undefined}
                  actions={
                    <a className={buttonClass({ variant: "secondary", size: "sm" })} href={`/api/imports/${id}/problems`} download>
                      <Icon name="download" /> Problems file
                    </a>
                  }
                />
                <Table caption="Rows it could not take" layout="fixed" embedded stack="line" className="growth-fit growth-flush-table growth-problems">
                  <THead>
                    <Tr>
                      <Th>Problem and the row</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {imp.problems.map((p) => (
                      <Tr key={`${p.fileIndex}:${p.line}`}>
                        <Td>
                          <IdentCell
                            title={ROW_REASON_COPY[p.reason as RowReason] ?? p.reason}
                            titleText={ROW_REASON_COPY[p.reason as RowReason] ?? p.reason}
                            sub={
                              <span className="growth-problem-row">
                                <span className="growth-problem-line">Line {p.line}</span> {p.cells.filter(Boolean).join(", ") || "Empty"}
                              </span>
                            }
                          />
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
                {imp.skipped > imp.problems.length ? <p className="growth-muted growth-small">{`The first ${imp.problems.length} are shown; the problems file holds up to 1,000.`}</p> : null}
              </section>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
