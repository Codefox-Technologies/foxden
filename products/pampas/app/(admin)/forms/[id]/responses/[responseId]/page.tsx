import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { formatBytes, formatDuration } from "@codefox/shared/format";
import { acceptResponseAction, deleteResponseAction, rejectSpamResponseAction, restoreResponseAction } from "@/app/(admin)/forms/actions";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { buttonClass, Card, Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { Facts, HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { adminUsageUrl, aiAvailableForForm, aiNotReadyReason, aiNotSetUp } from "@/lib/ai/client";
import { AI_OFF_WORDS, GATEWAY_REFUSAL_WORDS } from "@/lib/ai/words";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { deliveredToFennec, fennecResponseHref } from "@/lib/destinations/fennec-link";
import { getPairing } from "@/lib/destinations/pairing";
import { resolveSummaryCopy } from "@/components/charts/summary-copy";
import { MIN_TIMED_MS } from "@/lib/exports/csv";
import { adjacentResponses, getResponseDetail, givenEmails } from "@/lib/responses/admin";
import { listResponseDeliveries } from "@/lib/responses/reads";
import { TOMBSTONE_GRACE_MS } from "@/lib/retention/sweep";
import { DeletedBanner } from "../DeletedBanner";
import { SpamBanner } from "../SpamBanner";
import { readListParams, withListParams, type ListSearchParams } from "../list-params";
import { answerDisplay, DESTINATION_WORDS, deliveryState, deliverySummary, respondentName, responseState } from "../response-words";
import { BriefCard } from "./BriefCard";
import { attachBriefToFennecAction, briefResponseAction } from "./actions";
import { DeleteResponseButton } from "./DeleteResponseButton";

export const metadata: Metadata = { title: "Response" };

export const dynamic = "force-dynamic";


/** Hidden fields and UTM tags: what the page that embedded the form sent, as typed. */
function ClientSupplied({ map }: { map: Record<string, string> }) {
  return (
    <ul className="grid gap-1">
      {Object.entries(map).map(([key, value]) => (
        <li key={key} className="break-all font-mono text-xs">
          {key}: {value}
        </li>
      ))}
    </ul>
  );
}

export default async function ResponseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; responseId: string }>;
  searchParams: Promise<ListSearchParams>;
}) {
  const { id, responseId } = await params;
  const user = await requirePageUser(`/forms/${id}/responses/${responseId}`);
  const list = readListParams(await searchParams);
  const [detail, form, pairing, deliveries, given, adjacent] = await Promise.all([
    getResponseDetail(id, responseId),
    db.select({ settings: forms.settings, passwordHash: forms.passwordHash }).from(forms).where(eq(forms.id, id)).limit(1).then((rows) => rows[0]),
    getPairing("fennec"),
    listResponseDeliveries(id, responseId),
    givenEmails(id, [responseId]),
    adjacentResponses(id, list.filter, list.narrow, responseId),
  ]);
  if (!detail) notFound();
  const { response, answers, definition, revisions, recipient } = detail;
  const state = responseState(response);
  const fieldTypeByKey = new Map(definition.fields.map((f) => [f.key, f.type]));
  const fieldByKey = new Map(definition.fields.map((f) => [f.key, f]));
  const responseHref = (other: string) => withListParams(`/forms/${id}/responses/${other}`, list);
  const configuredForForm = Boolean(form && aiAvailableForForm(form.settings, form.passwordHash !== null));
  // Connected to Admin is not enough: Admin must serve the brief's `best` tier now.
  const notReady = await aiNotReadyReason("best");
  const hideBrief = aiNotSetUp(notReady);
  const unavailableReason = response.deletedAt || !["submitted", "edited"].includes(response.status)
    ? "AI briefing is available only for submitted responses."
    : notReady === "not_configured"
      // The suite's wording says AI is switched on by connecting Admin, which only whoever runs the instance can act on
      // (plain words, gate G4); a member is told who can.
      ? user.role === "admin" ? AI_OFF_WORDS : "AI is not set up on this server. Someone who manages Pampas can turn it on."
      : !configuredForForm
        ? form?.passwordHash != null && form.settings.aiEnabled === undefined
          ? "AI features are off for this form because it is password-protected. Turn them on in the form's Share page."
          : "AI features are turned off for this form."
        : notReady
          ? GATEWAY_REFUSAL_WORDS[notReady]
          : undefined;
  // The list's naming (response-words.ts), so a row that reads as an email never opens as "Anonymous".
  const respondent = respondentName({ recipientEmail: recipient ? recipient.email ?? "recipient (purged)" : null, verifiedEmail: response.verifiedEmail }, given.get(responseId));
  const title = <>Response from {respondent ?? "an anonymous respondent"}{response.submittedAt ? <> · <LocalTime at={response.submittedAt} format="date" /></> : null}</>;
  // Only once a submit reached Fennec, and only where Fennec's address is known: Fennec's find page resolves the lead on click.
  const fennecHref = deliveredToFennec(deliveries) ? fennecResponseHref(originFor("fennec", process.env), responseId) : null;
  const failed = deliveries.some((d) => d.status === "dead");
  // A deleted response (rejected as spam, say) is no longer waiting on anyone: no spam banner, nothing "held back".
  const heldBack = response.suspectedSpam && !response.deletedAt;

  return (
    <>
      <HeadBand composition="record">
        <PageHeader
          title={title}
          actions={
            <>
              {adjacent.previous ? <NextLink className={buttonClass()} href={responseHref(adjacent.previous)}><Icon name="chevron-left" />Previous</NextLink> : null}
              {adjacent.next ? <NextLink className={buttonClass()} href={responseHref(adjacent.next)}>Next<Icon name="chevron-right" /></NextLink> : null}
              {fennecHref ? <a className={buttonClass()} href={fennecHref} target="_blank" rel="noopener noreferrer">Open in Fennec<Icon name="external-link" /></a> : null}
              {response.deletedAt ? null : <DeleteResponseButton remove={deleteResponseAction.bind(null, id, responseId)} restore={restoreResponseAction.bind(null, id, responseId)} />}
            </>
          }
          state={
            <>
              <Chip tone={state.tone} icon={<Icon name={state.icon} size={14} />}>{state.label}</Chip>
              {response.testMode ? <Chip tone="quiet" icon={<Icon name="flask-conical" size={14} />}>Test</Chip> : null}
            </>
          }
          description={
            <>
              {response.submittedAt ? <>Submitted <LocalTime at={response.submittedAt} format="datetime" /></> : "Not submitted"}
              {" "}to version {response.versionNumber}, {respondent ? <>by {respondent}</> : "anonymously"}
              {response.status === "edited" && response.editedAt ? <>; edited <LocalTime at={response.editedAt} format="datetime" /></> : null}.
            </>
          }
        />
        <FactsStrip
          items={[
            { label: "Submitted", value: response.submittedAt ? <LocalTime at={response.submittedAt} format="relative" /> : null },
            { label: "Version", value: `v${response.versionNumber}` },
            { label: "Duration", value: response.durationMs === null || response.durationMs < MIN_TIMED_MS ? "–" : formatDuration(response.durationMs / 1000) },
            heldBack
              ? { label: "Deliveries", value: "Held back", sub: "until it is accepted", tone: "attention" as const }
              : { label: "Deliveries", value: deliverySummary(deliveries.map((d) => d.status)), tone: failed ? "urgent" as const : undefined },
            { label: "Response", value: response.id, mono: true },
          ]}
        />
      </HeadBand>

      <div className="grid gap-6 px-4 py-6 sm:px-6">
        {response.deletedAt ? (
          <DeletedBanner
            purgedOn={<LocalTime at={new Date(response.deletedAt.getTime() + TOMBSTONE_GRACE_MS)} format="date" />}
            restore={restoreResponseAction.bind(null, id, responseId)}
          />
        ) : null}
        {heldBack ? (
          <SpamBanner reasons={response.spamReasons} accept={acceptResponseAction.bind(null, id, responseId)} reject={rejectSpamResponseAction.bind(null, id, responseId)} />
        ) : null}

        <DetailLayout
          asideTitle="Details"
          asideTitleHidden
          main={
            <div className="grid gap-6">
              {definition.pages.map((page, index) => {
                const pageAnswers = answers.filter((answer) => answer.pageId === page.id);
                if (pageAnswers.length === 0) return null;
                return (
                  <Card key={page.id}>
                    <CardHeader title={resolveSummaryCopy(page.title ?? "") || `Page ${index + 1}`} ruled />
                    <CardBody>
                      {/* question above answer, full width: a long question wraps instead of squeezing into a label column */}
                      <dl className="grid gap-4">
                        {pageAnswers.map((answer) => {
                          const shown = answer.text ? answerDisplay(fieldByKey.get(answer.fieldKey), answer.text) : null;
                          return (
                          <div key={answer.fieldKey} className="grid gap-1">
                            <dt className="font-medium break-words">{answer.label}</dt>
                            <dd className="grid gap-1 whitespace-pre-wrap break-words">
                              {/* a signature is a picture first: the mark, then the file row and the "signed when, how" line */}
                              {fieldTypeByKey.get(answer.fieldKey) === "signature" ? (
                                <>
                                  {answer.files?.[0]?.url ? (
                                    // eslint-disable-next-line @next/next/no-img-element -- a 1-hour signed path, not an optimizable asset
                                    <img
                                      src={answer.files[0].url}
                                      alt={`Signature for ${answer.label}`}
                                      className="max-h-32 max-w-full rounded-md border border-border bg-white p-2"
                                    />
                                  ) : null}
                                  {answer.text ? <span className="text-muted">{answer.text}</span> : null}
                                </>
                              ) : null}
                              {/* a file answer's text is its raw file ids: the file list IS the answer */}
                              {answer.files ? (
                                <ul className="grid gap-1">
                                  {answer.files.map((file) => (
                                    <li key={file.fileId} className="flex flex-wrap items-center gap-2">
                                      {file.url ? <Link href={file.url} target="_blank">{file.name}</Link> : <span>{file.name}</span>}
                                      <span className="text-muted">{formatBytes(file.size)}</span>
                                      {file.expired ? <Chip size="sm" tone="quiet">Expired</Chip> : null}
                                    </li>
                                  ))}
                                </ul>
                              ) : fieldTypeByKey.get(answer.fieldKey) === "signature" ? null : shown?.href ? (
                                <Link href={shown.href} {...(shown.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}>{shown.text}</Link>
                              ) : (
                                shown?.text
                              )}
                            </dd>
                          </div>
                          );
                        })}
                      </dl>
                    </CardBody>
                  </Card>
                );
              })}
              {answers.length === 0 ? (
                <Card>
                  <CardHeader title="Answers" subtitle="No answers recorded." />
                </Card>
              ) : null}

              {/* No AI at all (not connected, or Admin holds no key): the box has nothing to offer, so it is not drawn. */}
              {hideBrief ? null : (
                <BriefCard
                  unavailableReason={unavailableReason}
                  adminUsageUrl={adminUsageUrl()}
                  runBrief={briefResponseAction.bind(null, id, responseId)}
                  attachBrief={pairing ? attachBriefToFennecAction.bind(null, id, responseId) : undefined}
                />
              )}

              {revisions.length > 0 ? (
                <Card>
                  <CardHeader title="Revisions" count={revisions.length} subtitle="Prior answers kept from each respondent edit, newest first." ruled />
                  <CardBody>
                    <Timeline order="descending" timeFormat="datetime">
                      {revisions.map((revision) => (
                        <TimelineEvent
                          key={revision.id}
                          at={revision.editedAt}
                          title="Edited by the respondent"
                          icon={<Icon name="pencil" size={12} />}
                          fold
                          foldLabel="Answers before this edit"
                        >
                          <Facts items={revision.answers.map((answer) => ({ key: answer.fieldKey, label: answer.label, value: answer.text }))} />
                        </TimelineEvent>
                      ))}
                    </Timeline>
                  </CardBody>
                </Card>
              ) : null}
            </div>
          }
          aside={
            <>
              <Card>
                <CardHeader title="Details" ruled />
                <CardBody>
                  <Facts
                    items={[
                      {
                        label: "Respondent",
                        value: respondent ? (
                          <span className="flex flex-wrap items-center gap-2">
                            {recipient && !recipient.email ? respondent : <Person name={respondent} size="xs" />}
                            {response.verifiedEmail ? <Chip size="sm" tone="success" icon={<Icon name="badge-check" size={12} />}>Email-verified</Chip> : null}
                          </span>
                        ) : "Anonymous",
                      },
                      ...(Object.keys(response.hidden).length ? [{ label: "Hidden fields, as sent", value: <ClientSupplied map={response.hidden} /> }] : []),
                      ...(Object.keys(response.utm).length ? [{ label: "UTM, as sent", value: <ClientSupplied map={response.utm} /> }] : []),
                    ]}
                  />
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="Deliveries" count={deliveries.length} ruled />
                {deliveries.length > 0 ? (
                  <List label="Deliveries">
                    {deliveries.map((delivery) => {
                      const mark = deliveryState(delivery.status);
                      return (
                        <ListItem
                          key={delivery.id}
                          title={DESTINATION_WORDS[delivery.destinationType] ?? delivery.destinationType}
                          sub={`${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"}${delivery.lastStatusCode ? `, last answered ${delivery.lastStatusCode}` : ""}`}
                          meta={<LocalTime at={delivery.updatedAt} format="relative" />}
                          trail={<Chip size="sm" tone={mark.tone} icon={<Icon name={mark.icon} size={12} />}>{mark.label}</Chip>}
                        />
                      );
                    })}
                  </List>
                ) : (
                  <CardBody>
                    <p className="text-muted">
                      {heldBack ? "Held back until the response is accepted." : "Nothing was sent for this response."}
                    </p>
                  </CardBody>
                )}
              </Card>
            </>
          }
        />
      </div>
    </>
  );
}
