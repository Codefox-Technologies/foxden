import type { Metadata } from "next";
import { personLabel, shownAddress } from "@/lib/guest-label";
import Link from "next/link";
import { notFound } from "next/navigation";
import AccessCodeControl from "@/components/dashboard/AccessCodeControl";
import styles from "@/components/dashboard/dashboard.module.css";
import DocumentActions from "@/components/dashboard/DocumentActions";
import AllowAddress from "@/components/dashboard/AllowAddress";
import RecipientActions from "@/components/dashboard/RecipientActions";
import { statusChipLabel, statusChipTone } from "@/components/dashboard/status";
import VisibilityControl from "@/components/dashboard/VisibilityControl";
import ShareControl from "@/components/dashboard/ShareControl";
import StuckWork from "@/components/dashboard/StuckWork";
import { eq } from "drizzle-orm";
import { Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardFooter, CardHeader, CardSep, SubHead } from "@/packages/brand/react/Card";
import { Card, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { CopyButton } from "@/packages/brand/react/copy";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Facts, HeadBand, SyncState } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Steps, type StepItem } from "@/packages/brand/react/Navigation";
import { Alert, ReadOnlyNote } from "@/packages/brand/react/Notice";
import { personHueMap } from "@/packages/brand/react/person-hues";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { documentChain, eventWords, NOT_EMAILED_VERB, STATE_EVENT_LOOK, type StateEvent } from "@/lib/documents/chain";
import { users } from "@/lib/db/schema";
import LinkControl from "@/components/dashboard/LinkControl";
import { LINK_SHARING_COPY, SHARE_GRANT_COPY, VISIBILITY_COPY, VISIBILITY_FIELD } from "@codefox/shared/access";
import { canRemoveDocument, visibilityOf } from "@/lib/documents/visibility";
import { playgroundOn } from "@/lib/playground";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { otpRequiredFor } from "@/lib/ceremony/state";
import { mailIsOff } from "@/lib/config/env";
import { stuckWork } from "@/lib/jobs/stuck";
import { db } from "@/lib/db/client";
import { getDocumentDetail, type TimestampStatus } from "@/lib/documents/queries";
import {
  isDeliveryConcern,
  mailStatusFor,
  BLOCK_LABEL,
  mailStatusLabel,
  wasNotEmailed,
  type MailStatus,
} from "@/lib/documents/mail-status";
import { emailBlocks } from "@/lib/email/blocked";
import { documentShareEmails, listDocumentShares } from "@/lib/documents/shares";
import { getDocumentLink } from "@/lib/documents/links";
import { listActiveMembers } from "@/lib/members/list";
import type { RecipientRow } from "@/lib/documents/recipients";
import type { DocumentStatus } from "@/lib/lifecycle";
import { viewerSigningRow } from "@/lib/documents/viewer-turn";
import { isParticipantRole, ROLE_LABELS, type RecipientRole } from "@/lib/documents/roles";
import { ArchivedNoteActions } from "@/components/dashboard/ArchiveActions";
import { templateUsage } from "@/lib/documents/templates";
import { inUseWords } from "@/lib/documents/template-view";
import TemplateView from "./TemplateView";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { signingHref } from "@/lib/signing-href";
import { libraryPageHref, sourceRecordHref } from "@/lib/library/links";
import { formatDateTime } from "@codefox/shared/format";
import { mailSetupInAdmin } from "@/lib/config/in-admin";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";

export const metadata: Metadata = { title: "Document" };
export const dynamic = "force-dynamic";

/** One en-GB date format across the suite (den library H2): "5 Nov 2026, 11:42", and
 *  one clock: UTC, the zone the audit chain, the activity and the verify page keep. */
function fmt(d: Date | null): string {
  return d ? formatDateTime(d, { timeZone: "UTC", zone: true }) : "";
}
const clock = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

interface Step {
  label: string;
  at: Date | null;
  declined?: boolean;
}

/** Where a recipient stands, as a status chip: a word and an icon, never the accent (canon 6). */
function recipientState(r: RecipientRow, docStatus: string, notEmailed: boolean): { label: string; tone: ChipTone; icon: IconName } {
  if (r.declinedAt) return { label: "Declined", tone: "danger", icon: "circle-x" };
  if (r.completedAt)
    return { label: r.role === "approver" ? "Approved" : r.role === "viewer" ? "Acknowledged" : "Signed", tone: "success", icon: "circle-check" };
  if (docStatus === "draft") return { label: "Not sent yet", tone: "quiet", icon: "circle-dashed" };
  // Declined, voided or expired before they acted: nobody waits on them any more.
  if (docStatus !== "pending") return { label: "Did not act", tone: "quiet", icon: "circle-slash" };
  if (r.viewedAt) return { label: "Opened, not finished", tone: "info", icon: "eye" };
  if (r.sentAt && notEmailed) return { label: "Not emailed", tone: "warning", icon: "mail" };
  if (r.sentAt) return { label: "Waiting", tone: "info", icon: "send" };
  return { label: "Not yet their turn", tone: "quiet", icon: "clock" };
}

const TIMESTAMP_CHIP: Record<TimestampStatus, string | null> = {
  timestamped: "Trusted timestamp applied",
  pending: "Trusted timestamp pending",
  failed: "Trusted timestamp failed",
  none: null,
};

/** sent → viewed → signed (approved, acknowledged)/declined, from the recipient row's timestamps. */
function timelineSteps(r: RecipientRow, notEmailed: boolean): Step[] {
  const steps: Step[] = [
    // A hand-over (0028) comes first: Sent and Viewed below are the new
    // signer's, the row having been reset when it changed hands.
    ...(r.delegatedAt && r.delegatedFrom
      ? [{ label: `Delegated from ${r.delegatedFrom}`, at: r.delegatedAt }]
      : []),
    { label: notEmailed ? "Link ready" : "Sent", at: r.sentAt },
    { label: "Viewed", at: r.viewedAt },
  ];
  if (r.declinedAt) steps.push({ label: "Declined", at: r.declinedAt, declined: true });
  else
    steps.push({
      label: r.role === "approver" ? "Approved" : r.role === "viewer" ? "Acknowledged" : "Signed",
      at: r.completedAt,
    });
  return steps;
}

/**
 * The recipient's steps for the library's Steps: done once stamped, the first unstamped one current. On a document
 * that closed (declined, voided, expired) nothing is current: it waits on nobody.
 */
function stepItems(r: RecipientRow, notEmailed: boolean, open: boolean): StepItem[] {
  let current = !open;
  return timelineSteps(r, notEmailed).map((s) => {
    if (s.declined) return { label: s.label, description: fmt(s.at), status: "error" };
    if (s.at) return { label: s.label, description: fmt(s.at), status: "done" };
    const status = current ? "upcoming" : "current";
    current = true;
    return { label: s.label, description: status === "current" ? `Waiting for ${personLabel(r.name, r.email)}` : undefined, status };
  });
}

/** An archived record's note (0039): when, by whom, and the way back. Templates use it too. */
async function archivedNoteFor(
  doc: { id: string; title: string; kind: string; status: DocumentStatus; archivedAt: Date | null; archivedBy: string | null },
  canAct: boolean,
  canRemove: boolean,
) {
  const [by] = doc.archivedBy
    ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, doc.archivedBy)).limit(1)
    : [];
  // An archived template an integration still draws from says so before Delete permanently.
  const inUse = canAct && doc.kind === "template" ? inUseWords((await templateUsage(db, [doc.id])).get(doc.id)) : null;
  const on = doc.archivedAt!.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const what = doc.kind === "template" ? "templates" : "documents";
  return (
    <ReadOnlyNote
      data-testid="archived-note"
      title="Archived"
      action={canAct ? <ArchivedNoteActions docId={doc.id} title={doc.title} status={doc.status} template={doc.kind === "template"} canRemove={canRemove} inUse={inUse} /> : undefined}
    >
      Archived on {on}
      {by ? ` by ${personLabel(by.name, by.email)}` : ""}. It&rsquo;s out of your {what} list; restore it to work on it again.
    </ReadOnlyNote>
  );
}

export default async function DocumentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requirePageUser();
  const { id } = await params;
  const detail = await getDocumentDetail(db, id);
  // 404 (not 403) on another owner's document — don't confirm it exists. A
  // person the document is shared with (0018) reaches it here too, as a viewer.
  const sharedEmails = detail ? await documentShareEmails(db, id) : [];
  if (!detail || !canAccessDocument(user, detail.doc, { sharedEmails })) notFound();
  const { doc, recipients, fields, revisions, timestampStatus, verifyUrl } = detail;
  const sealed = revisions.length > 0;
  // The filed copy in Vulpes Library, once Library has taken it and its origin is configured.
  const libraryHref = libraryPageHref(doc.libraryPageId);
  // The deal this document was made for, when its app made it and its origin is configured.
  const sourceLink = sourceRecordHref({ app: doc.sourceApp, kind: doc.sourceKind, id: doc.sourceId });
  // The playground keeps every document private to its owner, with no shares
  // and no link (lib/playground.ts): there is no sharing to manage, and the
  // share picker would list every playground member's address.
  const onPlayground = playgroundOn();
  // A template is not a document in flight: it has its own page.
  // Void and Delete are its owner's and a manager's alone (`canRemoveDocument`), so nobody else is offered them.
  const canRemove = canAccessDocument(user, doc) && canRemoveDocument(user, doc);
  const archivedNote = doc.archivedAt ? await archivedNoteFor(doc, canAccessDocument(user, doc), canRemove) : null;
  if (doc.kind === "template")
    return (
      <TemplateView
        detail={detail}
        viewerId={user.id}
        onPlayground={onPlayground}
        canAct={canAccessDocument(user, doc)}
        canRemove={canRemove}
        archivedNote={archivedNote}
      />
    );
  // Only the owner manages who can see this, so only the owner needs the share
  // list — mirrors VisibilityControl's gate and skips the query for everyone
  // else.
  const canManageSharing = doc.ownerId === user.id && !onPlayground;
  // What every document action's guard allows (`requireDocAccess`): the ladder,
  // never a share. Someone who reaches this page only by a share reads it, so
  // its controls are not drawn for them (each would answer "Document not
  // found") and the page says it is read-only instead.
  const canAct = canAccessDocument(user, doc);
  // Archived (0039): read-only until restored, so nothing that changes it is drawn.
  const canChange = canAct && !doc.archivedAt;
  // The owner's sharing surface: current shares, the org members the picker
  // offers, and the live link (if any). All three are owner-only and skipped
  // for everyone else, mirroring the card's gate.
  const [shares, members, docLink] = canManageSharing
    ? await Promise.all([
        listDocumentShares(db, id),
        listActiveMembers(db),
        getDocumentLink(db, id),
      ])
    : ([[], [], null] as [
        Awaited<ReturnType<typeof listDocumentShares>>,
        Awaited<ReturnType<typeof listActiveMembers>>,
        Awaited<ReturnType<typeof getDocumentLink>>,
      ]);
  // Everyone with a turn: signers, approvers and viewers (cc has none).
  const signers = recipients.filter((r) => isParticipantRole(r.role));
  const ccs = recipients.filter((r) => r.role === "cc");
  // What happened to each invite after we handed it off. Read from the audit
  // chain, so "suppressed (test mode)" and "sent, never acknowledged" stop
  // being facts only an audit-log reader could find.
  const mailStatus = await mailStatusFor(db, recipients);
  // Who Corsac no longer writes to, now: said on a draft too, before it is sent.
  const blocks = await emailBlocks(db, recipients.map((r) => r.email));
  const mailOff = mailIsOff();
  const notEmailed = (r: RecipientRow) => wasNotEmailed(mailStatus.get(r.id));
  const canSignNow = (r: RecipientRow) => doc.status === "pending" && !!r.signingToken && !r.completedAt && !r.declinedAt;
  // The signed-in viewer's own unfinished signing row. A sender who put
  // themselves on the document gets the invite email now, but this is the
  // louder half of the same answer: land on the document, see that it is
  // waiting on YOU, sign without leaving the page.
  const myTurn = doc.status === "pending" ? viewerSigningRow(signers, user.email) : null;

  const live = doc.status === "draft" || doc.status === "pending";
  const mailNote = (r: RecipientRow) => {
    const status: MailStatus | undefined = mailStatus.get(r.id);
    const concern = status ? isDeliveryConcern(status) : true;
    // On a finished document it matters only where an email did not arrive.
    const block = live || (status && concern) ? (blocks.get(r.email.toLowerCase()) ?? null) : null;
    if (!status && !block) return null;
    return (
      <Alert
        data-testid="mail-status"
        tone={concern || block ? "warning" : "plain"}
        size="sm"
        live="off"
        icon={<Icon name={concern || block ? "alert" : "mail"} />}
        action={
          block === "bounced" && canChange ? (
            <AllowAddress
              docId={doc.id}
              recipientId={r.id}
              name={personLabel(r.name, r.email)}
              next={doc.status === "pending" && r.sentAt && !r.completedAt ? "Resend the invite to write to them now." : live ? undefined : "What was held back earlier is not sent again."}
            />
          ) : undefined
        }
      >
        {status && (concern || !block) ? mailStatusLabel(status, block) : BLOCK_LABEL[block!]}
      </Alert>
    );
  };

  // Background work on this document that gave up: it runs again only when somebody asks.
  const stuck = canChange ? await stuckWork(db, { documentId: id }) : [];

  // The record's key facts (canon 4.1) and its whole chain, newest first.
  const chain = await documentChain(db, id);
  const [owner] = doc.ownerId
    ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, doc.ownerId)).limit(1)
    : [];
  const ownerName = owner ? personLabel(owner.name, owner.email) : null;
  const hues = personHueMap([...(owner ? [{ id: owner.email }] : []), ...recipients.map((r) => ({ id: r.email.toLowerCase() }))]);
  const hueOf = (email: string) => hues.get(email.toLowerCase());
  const done = signers.filter((r) => r.completedAt);
  const lastDone = [...done].sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())[0];
  const waitingOn = doc.status === "pending" ? signers.find((r) => !r.completedAt && !r.declinedAt && r.sentAt) : undefined;
  const firstSent = recipients.map((r) => r.sentAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
  const facts = [
    owner && { label: "Owner", value: <Person name={personLabel(owner.name, owner.email)} hue={hueOf(owner.email)} size="xs" /> },
    firstSent && recipients.filter((r) => r.sentAt).every(notEmailed)
      ? { label: "Sent", value: "Not emailed", sub: "mail was off" }
      : { label: "Sent", value: firstSent ? fmt(firstSent) : "Not sent yet" },
    signers.length > 0 && {
      label: "Signatures",
      value: `${done.length} of ${signers.length}`,
      sub: lastDone ? `${personLabel(lastDone.name, lastDone.email)} at ${clock(lastDone.completedAt!)}` : undefined,
    },
    waitingOn && {
      label: "Waiting on",
      value: <Person name={personLabel(waitingOn.name, waitingOn.email)} hue={hueOf(waitingOn.email)} size="xs" />,
      sub: waitingOn.viewedAt ? `opened ${clock(waitingOn.viewedAt)}` : "not opened yet",
    },
    { label: "Created", value: fmt(doc.createdAt) },
  ].filter((f): f is Exclude<typeof f, false | undefined | null | ""> => !!f);

  return (
    <main className={styles.main}>
      {/* The record (canon 4.1): its name and state in the title, one line of
          what it is, its actions, then its key facts in the band. */}
      <HeadBand composition="record" className={styles.band}>
        <PageHeader
          back={doc.archivedAt ? { href: "/documents?status=archived", label: "Archived" } : { href: "/documents", label: "Documents" }}
          title={doc.title}
          state={
            <Chip data-testid="doc-status-chip" tone={statusChipTone(doc.status)}>
              {statusChipLabel(doc.status)}
            </Chip>
          }
          description={`${doc.ordering === "sequential" ? "Signing in order" : "Signing in parallel"} · ${doc.pageCount ?? 0} ${
            doc.pageCount === 1 ? "page" : "pages"
          }, ${fields.length} ${fields.length === 1 ? "field" : "fields"}${ccs.length ? ` · ${ccs.length} cc` : ""}`}
          actions={
            <>
              {sourceLink && (
                <AppAction app={sourceLink.app} href={sourceLink.href}>
                  {sourceLink.label}
                </AppAction>
              )}
              {/* One filled control per page. */}
              {canChange && doc.status === "draft" && (
                <Link href={`/documents/${doc.id}/builder`} className="fx-btn fx-btn-primary">
                  Edit document
                </Link>
              )}
              {!sealed && (
                <a href={withBasePath(`/api/documents/${doc.id}/pdf`)} className="fx-btn">
                  Download original
                </a>
              )}
              {canChange && <DocumentActions docId={doc.id} title={doc.title} status={doc.status} kind={doc.kind} canRemove={canRemove} />}
            </>
          }
        />
        <FactsStrip items={facts} />
      </HeadBand>

      <DetailLayout
        asideTitle="Document activity and sharing"
        asideTitleHidden
        main={
          <div className={styles.recordStack}>
            {archivedNote}
            {!canAct && (
              <ReadOnlyNote data-testid="read-only-document">
                {ownerName ?? "Its owner"} shared this document with you to read. Sending it, changing it or voiding it
                stays with its owner.
              </ReadOnlyNote>
            )}

            {myTurn?.signingToken && (
              <Alert
                data-testid="your-turn-banner"
                tone="info"
                live="off"
                icon={<Icon name="pen-line" />}
                title="Your signature is needed"
                action={
                  <a href={signingHref(myTurn.signingToken)} target="_blank" rel="noreferrer" className="fx-btn fx-btn-primary">
                    Sign now
                  </a>
                }
              >
                You are a signer on this document. Sign it here, with no need to find the invite in your inbox.
              </Alert>
            )}

            {canChange && signers.some((r) => canSignNow(r) && notEmailed(r)) && (
              <Alert
                data-testid="mail-off"
                tone="warning"
                live="off"
                icon={<Icon name="mail" />}
                title={mailOff ? "Mail is off: these invites were not emailed" : "Mail was off: these invites were not emailed"}
              >
                {mailOff ? (
                  <>
                    The document is open for signature. For anyone marked Not emailed, use Copy signing link in their
                    menu and pass it on yourself, or turn mail on and resend.{" "}
                    <MailOffHowTo adminHref={mailSetupInAdmin()} />
                    {signers.some((r) => otpRequiredFor(doc, r)) &&
                      " This document also asks for a code by email, which cannot arrive until mail is on, so a copied link stops there."}
                  </>
                ) : (
                  "Mail is on now. For anyone marked Not emailed, use Resend invite in their menu, or Copy signing link and pass it on yourself."
                )}
              </Alert>
            )}

            {stuck.length > 0 && <StuckWork subject={{ documentId: doc.id }} undone={stuck.map((w) => w.undone)} />}

            {sealed && (
              <Card>
                <CardHeader
                  title="Sealed document"
                  actions={
                    TIMESTAMP_CHIP[timestampStatus] && (
                      <Chip
                        tone={timestampStatus === "failed" ? "warning" : timestampStatus === "pending" ? "info" : "success"}
                        icon={<Icon name={timestampStatus === "failed" ? "alert" : timestampStatus === "pending" ? "clock" : "badge-check"} />}
                      >
                        {TIMESTAMP_CHIP[timestampStatus]}
                      </Chip>
                    )
                  }
                />
                <CardBody>
                  {timestampStatus === "failed" && (
                    <Alert tone="warning" size="sm" live="off">
                      This document is sealed, but no trusted timestamp could be obtained. The seal is valid; the sealing
                      time is the server&apos;s own.
                    </Alert>
                  )}
                  {verifyUrl && (
                    <Facts
                      items={[
                        {
                          label: "Verify link",
                          value: (
                            <span className={styles.verifyRow}>
                              <a href={verifyUrl} className={styles.verifyUrl}>
                                {verifyUrl}
                              </a>
                              <CopyButton value={verifyUrl} label="Copy verify link" />
                            </span>
                          ),
                        },
                      ]}
                    />
                  )}
                </CardBody>
                {/* The sealed PDF is what the sender came back for, so on a
                    sealed document it is the one filled control on the page. */}
                <CardFooter
                  actions={
                    <>
                      <a href={withBasePath(`/api/documents/${doc.id}/pdf`)} className="fx-btn">
                        Download original
                      </a>
                      {doc.certificateFileKey && (
                        <a href={withBasePath(`/api/documents/${doc.id}/certificate`)} className="fx-btn">
                          Download certificate
                        </a>
                      )}
                      {/* Every terminal state is sealed, but only a completed one was signed by everyone:
                          a declined, voided or expired copy carries that stamp instead. */}
                      <a href={withBasePath(`/api/documents/${doc.id}/artifact`)} className="fx-btn fx-btn-primary">
                        {doc.status === "completed" ? "Download signed PDF" : "Download sealed PDF"}
                      </a>
                      {libraryHref && (
                        <AppAction app="library" href={libraryHref}>
                          Open in Documents
                        </AppAction>
                      )}
                    </>
                  }
                >
                  Anyone with the verify link can check it, with no account.
                </CardFooter>
              </Card>
            )}

              <Card id="signers">
                <CardHeader
                  title="Recipients"
                  count={recipients.length}
                  ruled
                />
                {recipients.length === 0 && (
                  <CardBody>
                    <p className={styles.empty}>No recipients yet: add them in the builder.</p>
                  </CardBody>
                )}
                {signers.map((r, index) => {
                  const state = recipientState(r, doc.status, notEmailed(r));
                  const open = canSignNow(r);
                  const isMe = r.email.toLowerCase() === user.email.toLowerCase();
                  return (
                    <section key={r.id} aria-label={personLabel(r.name, r.email)}>
                      {index > 0 && <CardSep />}
                      <CardHeader
                        title={<Person name={personLabel(r.name, r.email)} detail={shownAddress(r.email) ?? undefined} hue={hueOf(r.email)} size="md" />}
                        actions={
                          <>
                            <Chip size="sm">
                              {ROLE_LABELS[r.role as RecipientRole] ?? "Signer"}
                              {r.orderIndex != null ? ` ${r.orderIndex}` : ""}
                            </Chip>
                            <Chip size="sm" tone={state.tone} icon={<Icon name={state.icon} />}>
                              {state.label}
                            </Chip>
                            {/* This recipient IS the signed-in sender ("I sign
                                too" in the builder): open the ceremony directly
                                instead of making them find the invite. The banner
                                above has it when it is their turn. */}
                            {open && isMe && r.id !== myTurn?.id && (
                              <a href={signingHref(r.signingToken!)} target="_blank" rel="noreferrer" className="fx-btn fx-btn-sm">
                                {r.role === "approver" ? "Approve now" : r.role === "viewer" ? "Review now" : "Sign now"}
                              </a>
                            )}
                            {canChange && <RecipientActions
                              docId={doc.id}
                              recipientId={r.id}
                              name={personLabel(r.name, r.email)}
                              signingPath={open ? signingHref(r.signingToken!) : null}
                              // Not for the signed-in sender's own row: they
                              // already have "Sign now" right there.
                              canResend={doc.status === "pending" && !!r.sentAt && !r.completedAt && !r.declinedAt && !isMe && !mailOff}
                            />}
                          </>
                        }
                      />
                      <CardBody size="sm" className={styles.recipientBody}>
                        {/* Nothing has happened to anyone on a draft, so its
                            recipients carry no row of empty steps. */}
                        {doc.status !== "draft" && (
                          <Steps aria-label={`${personLabel(r.name, r.email)}'s progress`} items={stepItems(r, notEmailed(r), doc.status === "pending")} />
                        )}
                        {mailNote(r)}
                        {canChange && doc.status === "pending" && !r.completedAt && !r.declinedAt && (
                          <AccessCodeControl
                            docId={doc.id}
                            recipientId={r.id}
                            name={personLabel(r.name, r.email)}
                            hasCode={r.authMethod === "email_link_code"}
                          />
                        )}
                        {r.declineReason && (
                          <Alert tone="danger" size="sm" live="off" icon={<Icon name="circle-x" />}>
                            Reason: {r.declineReason}
                          </Alert>
                        )}
                      </CardBody>
                    </section>
                  );
                })}
                {ccs.length > 0 && (
                  <>
                    <CardSep />
                    <CardBody size="sm">
                      <SubHead>Receives a copy</SubHead>
                      {ccs.map((r) => (
                        <div key={r.id} className={styles.ccRow}>
                          <Person name={personLabel(r.name, r.email)} detail={shownAddress(r.email) ?? undefined} hue={hueOf(r.email)} size="sm" />
                          {mailNote(r)}
                        </div>
                      ))}
                    </CardBody>
                  </>
                )}
              </Card>
          </div>
        }
        aside={
          <>
              <Card id="activity">
                <CardHeader
                  title="Activity"
                  count={chain.length}
                  aside={<SyncState tone="saved" icon={<Icon name="shield-check" />}>Hash-chained</SyncState>}
                />
                <CardBody>
                  <Timeline variant="audit" order="descending" groupBy="day" empty="Nothing has happened to it yet.">
                    {chain.map((e) => {
                      const look = STATE_EVENT_LOOK[e.type as StateEvent];
                      // A recipient's act names them; one an MCP call made names who asked for it, on a machine line.
                      const tool = !look?.byRecipient && e.byTool && !!e.by;
                      return (
                        <TimelineEvent
                          key={e.id}
                          at={e.at.toISOString()}
                          by={(look?.byRecipient || tool) && e.by ? e.by : undefined}
                          machine={tool || undefined}
                          title={e.notEmailed ? NOT_EMAILED_VERB : look?.byRecipient && e.by ? look.verb : eventWords(e.type)}
                          icon={look ? <Icon name={look.icon} /> : undefined}
                          tone={look?.tone ?? "neutral"}
                          code={e.hash}
                        />
                      );
                    })}
                  </Timeline>
                </CardBody>
                {verifyUrl && (
                  <CardFooter>
                    <span>
                      Every event&apos;s whole hash is on the <a className="fx-link" href={verifyUrl}>verify page</a> and in its evidence
                      export.
                    </span>
                  </CardFooter>
                )}
              </Card>

            {/* Sharing, for the owner only. The three arms stay distinct (the
                ladder, named readers, the link), as sections of one card,
                because together they answer one question. */}
            {doc.ownerId === user.id && !onPlayground && !doc.archivedAt && (
              <Card aria-labelledby="sharing-title">
                <CardHeader title={<span id="sharing-title">{VISIBILITY_FIELD.columnLabel}</span>} />
                <CardBody size="sm">
                  <SubHead>{VISIBILITY_FIELD.label}</SubHead>
                  <VisibilityControl documentId={doc.id} value={visibilityOf(doc)} />
                </CardBody>
                {/* Named-person view access and the link: documents only. */}
                {canManageSharing && (
                  <>
                    <CardSep />
                    <CardBody size="sm">
                      <SubHead>{SHARE_GRANT_COPY.title}</SubHead>
                      <ShareControl docId={doc.id} shares={shares} members={members} />
                    </CardBody>
                    <CardSep />
                    <CardBody size="sm">
                      <SubHead>{LINK_SHARING_COPY.title}</SubHead>
                      <LinkControl docId={doc.id} link={docLink} />
                    </CardBody>
                  </>
                )}
              </Card>
            )}
            {/* Everyone else who can open it: the level, read-only, and whose
                it is to change (setDocumentVisibilityAction is owner-only). */}
            {doc.ownerId !== user.id && !onPlayground && (
              <Card aria-labelledby="sharing-title" data-testid="sharing-read-only">
                <CardHeader title={<span id="sharing-title">{VISIBILITY_FIELD.columnLabel}</span>} />
                <CardBody size="sm">
                  <SubHead>{VISIBILITY_FIELD.label}</SubHead>
                  <ReadOnlyNote title={VISIBILITY_COPY[visibilityOf(doc)].label}>
                    {VISIBILITY_COPY[visibilityOf(doc)].blurb} Only the document&rsquo;s owner
                    {ownerName && `, ${ownerName},`} can change who can see it.
                  </ReadOnlyNote>
                </CardBody>
              </Card>
            )}
          </>
        }
      />
    </main>
  );
}
