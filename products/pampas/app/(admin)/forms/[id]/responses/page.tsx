import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { PickAll, PickBox } from "@/packages/brand/react/Selection";
import { IdentCell, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { figureHref } from "@/packages/brand/react/den-v9";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { answerPreviews, countListResponses, givenEmails, listResponses, RESPONSE_LIST_LIMIT } from "@/lib/responses/admin";
import { countResponses } from "@/lib/responses/reads";
import { headerLabel } from "@/lib/exports/csv";
import { TOMBSTONE_GRACE_MS } from "@/lib/retention/sweep";
import { acceptFromListAction, checkCsvExportAction, deleteManyFromListAction, restoreFromListAction, startCsvExportAction } from "./actions";
import { BulkResponses } from "./BulkResponses";
import { ExportCsvButton } from "./ExportCsvButton";
import { readListParams, withListParams, type ListSearchParams } from "./list-params";
import { ResponseFilters } from "./ResponseFilters";
import { answerDisplay, reasonWords, respondentName, responseState } from "./response-words";

export const metadata: Metadata = { title: "Responses" };

export const dynamic = "force-dynamic";

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
/** The list shows the first few questions as columns; the respondent's own email already has one. */
const PREVIEW_COLUMNS = 2;
const NOT_PREVIEWED = new Set(["statement", "section", "email", "file_upload", "signature"]);

export default async function ResponsesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/responses`);
  const [form] = await db.select({ key: forms.key, definition: formVersions.definition })
    .from(forms)
    .leftJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
    .where(eq(forms.id, id))
    .limit(1);
  if (!form) notFound();

  const sp = await searchParams;
  const list = readListParams(sp);
  const { filter, verified, recipientId } = list.filter;
  const { narrow } = list;
  // Only the list's own keys travel to the export, and the server reads them with the list's parser.
  const listSearch = Object.fromEntries(
    (["filter", "verified", "recipient", "q", "from", "to"] as const).flatMap((key) => (typeof sp[key] === "string" ? [[key, sp[key]]] : [])),
  );
  const [rows, total, counts] = await Promise.all([
    listResponses(id, list.filter, narrow, (list.page - 1) * RESPONSE_LIST_LIMIT),
    countListResponses(id, list.filter, narrow),
    countResponses(id),
  ]);
  const previewFields = (form.definition?.fields ?? []).filter((field) => !NOT_PREVIEWED.has(field.type)).slice(0, PREVIEW_COLUMNS);
  // Unverified: an email chip marks the verified ones, so a typed address reads as given.
  const [given, previews] = await Promise.all([
    givenEmails(id, rows.map((row) => row.id)),
    answerPreviews(rows.map((row) => row.id), previewFields.map((field) => field.key)),
  ]);
  const countedAt = new Date();
  const narrowed = Boolean(verified || recipientId || narrow.q || narrow.from || narrow.to);
  const columns = 5 + previewFields.length;
  const first = (list.page - 1) * RESPONSE_LIST_LIMIT + 1;
  const pageHref = (page: number) => withListParams(`/forms/${id}/responses`, list, page);
  const footer = total > RESPONSE_LIST_LIMIT ? (
    <span className="flex flex-wrap items-center gap-3">
      <span>{first.toLocaleString("en-GB")}–{(first + rows.length - 1).toLocaleString("en-GB")} of {total.toLocaleString("en-GB")}</span>
      {list.page > 1 ? <NextLink className={buttonClass({ size: "sm" })} href={pageHref(list.page - 1)}>Previous</NextLink> : null}
      {first + rows.length - 1 < total ? <NextLink className={buttonClass({ size: "sm" })} href={pageHref(list.page + 1)}>Next</NextLink> : null}
    </span>
  ) : undefined;

  const sentence = counts.total === 0 && counts.deleted === 0
    ? "No responses yet."
    : `${plural(counts.total, "response", "responses")}, ${counts.lastWeek.toLocaleString("en-GB")} in the last 7 days${counts.spam ? `; ${plural(counts.spam, "is", "are")} held back as suspected spam` : ""}.`;

  return (
    <>
      <HeadBand>
        <PageHeader
          title="Responses"
          description={sentence}
          actions={<ExportCsvButton formKey={form.key} start={startCsvExportAction.bind(null, id, listSearch)} filtered={narrowed || filter === "spam"} disabledReason={filter === "deleted" ? "Deleted responses are not exported. Switch to All responses to export." : undefined} checkStatus={checkCsvExportAction.bind(null, id)} />}
        />
        <ScopeLine icon={<Icon name="inbox" />} scope="Submitted responses">
          , drafts not counted · counted at <LocalTime at={countedAt} format="time" />
        </ScopeLine>
        <FiguresBand label="Responses">
          <Figure name="Responses" value={counts.total.toLocaleString("en-GB")} unit={counts.total === 1 ? "response" : "responses"} detail="Not counting deleted ones" />
          <Figure name="Last 7 days" value={counts.lastWeek.toLocaleString("en-GB")} unit="submitted" />
          <Figure
            name="Suspected spam"
            value={counts.spam.toLocaleString("en-GB")}
            unit="held back"
            tone={counts.spam > 0 ? "attention" : "plain"}
            detail={counts.spam > 0 ? "Accept one to send its deliveries" : "Nothing flagged"}
            filterHref={figureHref({ ...sp, page: undefined }, "filter", "spam")}
            pressed={filter === "spam"}
          />
          <Figure
            name="Deleted"
            value={counts.deleted.toLocaleString("en-GB")}
            unit="restorable"
            detail="Restorable for 30 days, then removed for good"
            filterHref={figureHref({ ...sp, page: undefined }, "filter", "deleted")}
            pressed={filter === "deleted"}
          />
        </FiguresBand>
      </HeadBand>

      <div className="px-4 py-6 sm:px-6">
        <BulkResponses
          ids={rows.filter((row) => row.deletedAt === null).map((row) => row.id)}
          remove={deleteManyFromListAction.bind(null, id)}
          toolbar={
            <ToolbarBand label="Filter responses">
              <ResponseFilters value={list.filter} narrow={narrow} counts={counts} matching={narrowed ? total : undefined} />
            </ToolbarBand>
          }
          footer={footer}
        >
          <THead>
            <Tr>
              <Th>{filter === "deleted" ? null : <PickAll aria-label="Select all responses on this page" />} Respondent</Th>
              {previewFields.map((field) => {
                const heading = headerLabel(field);
                return <Th key={field.key}><span className="block max-w-[11rem] truncate" title={heading}>{heading}</span></Th>;
              })}
              <Th>Status</Th>
              {/* the version gives way first on a narrower screen; the response page states it */}
              <Th className="max-2xl:hidden">Version</Th>
              <Th>Submitted</Th>
              <Th aria-label="Actions" />
            </Tr>
          </THead>
          <TBody>
            {rows.map((row) => {
              const state = responseState(row);
              const respondent = respondentName(row, given.get(row.id));
              return (
                <Tr key={row.id}>
                  <Td>
                    <IdentCell
                      pick={row.deletedAt ? undefined : <PickBox id={row.id} aria-label={`Select response from ${respondent ?? "an anonymous respondent"}`} />}
                      title={<Link asChild><NextLink href={withListParams(`/forms/${id}/responses/${row.id}`, list)}>{respondent ?? "Anonymous"}</NextLink></Link>}
                      titleText={respondent ?? "Anonymous"}
                      flags={
                        <>
                          {row.verifiedEmail ? <Chip size="sm" tone="quiet" icon={<Icon name="badge-check" size={12} />}>Email-verified</Chip> : null}
                          {row.testMode ? <Chip size="sm" tone="quiet" icon={<Icon name="flask-conical" size={12} />}>Test</Chip> : null}
                          {row.deletedAt ? <>to be purged on <LocalTime at={new Date(row.deletedAt.getTime() + TOMBSTONE_GRACE_MS)} format="date" /></> : null}
                        </>
                      }
                    />
                  </Td>
                  {previewFields.map((field) => {
                    const text = previews.get(row.id)?.get(field.key);
                    return (
                      <Td key={field.key}>
                        {text ? <span className="block max-w-[11rem] truncate" title={text}>{answerDisplay(field, text).text}</span> : null}
                      </Td>
                    );
                  })}
                  <Td>
                    <Chip
                      size="sm"
                      tone={state.tone}
                      icon={<Icon name={state.icon} size={12} />}
                      title={row.suspectedSpam ? `Flagged because ${reasonWords(row.spamReasons).join("; ")}` : undefined}
                    >
                      {state.label}
                    </Chip>
                  </Td>
                  <Td className="max-2xl:hidden">v{row.versionNumber}</Td>
                  <Td>{row.submittedAt ? <LocalTime at={row.submittedAt} format="relative" /> : null}</Td>
                  <Td>
                    {row.suspectedSpam || row.deletedAt ? (
                      <RowActions
                        label={`Actions for response from ${respondent ?? "an anonymous respondent"}`}
                        actions={[
                          {
                            label: "Accept response",
                            icon: <Icon name="check" />,
                            hidden: !row.suspectedSpam || row.deletedAt !== null,
                            run: acceptFromListAction.bind(null, id, row.id),
                            done: "Response accepted",
                            confirm: {
                              title: "Accept this response?",
                              message: "The flag is cleared and the deliveries it held back go out to this form's destinations now.",
                              confirmLabel: "Accept response",
                              tone: "primary",
                            },
                          },
                          {
                            label: "Restore",
                            icon: <Icon name="archive-restore" />,
                            hidden: row.deletedAt === null,
                            run: restoreFromListAction.bind(null, id, row.id),
                            done: "Response restored",
                          },
                        ]}
                      />
                    ) : null}
                  </Td>
                </Tr>
              );
            })}
            {rows.length === 0 ? (
              narrowed ? (
                <TableEmpty columns={columns} filtered title="No matching responses" hint="No responses match the current filters." />
              ) : filter === "spam" ? (
                <TableEmpty columns={columns} fox="flip" title="No suspected spam" hint="Responses flagged by the anti-spam signals will appear here." />
              ) : filter === "deleted" ? (
                <TableEmpty columns={columns} title="No deleted responses" hint="Deleted responses, whether you or the respondent deleted them, stay restorable here for 30 days." />
              ) : (
                <TableEmpty columns={columns} fox="listen" title="No responses yet" hint="Share the form to start collecting responses." />
              )
            ) : null}
          </TBody>
        </BulkResponses>
      </div>
    </>
  );
}
