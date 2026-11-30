import type { Metadata } from "next";
import { personLabel, shownAddress } from "@/lib/guest-label";
import { asc } from "drizzle-orm";
import Link from "next/link";
import styles from "@/components/dashboard/dashboard.module.css";
import { statusChipLabel, statusChipTone } from "@/components/dashboard/status";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { listDocumentsWithRecipients } from "@/lib/documents/queries";
import { templateUsage } from "@/lib/documents/templates";
import { inUseWords } from "@/lib/documents/template-view";
import { getInstanceSettings } from "@/lib/settings";
import { isVisibility, VISIBILITY_COPY } from "@codefox/shared/access";
import { canRemoveDocument, visibilityOf } from "@/lib/documents/visibility";
import { viewerSigningRow } from "@/lib/documents/viewer-turn";
import DocumentFilters, { type OwnerOption } from "./DocumentFilters";
import { listHref, type Kind } from "./list-href";
import { Chip } from "@/packages/brand/react/controls";
import { figureHref } from "@/packages/brand/react/den-v9";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Card } from "@/packages/brand/react/controls";
import { CardBody, CardFooter, CardHeader } from "@/packages/brand/react/Card";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { auditColumn, NOT_EMAILED_VERB, STATE_EVENT_LOOK } from "@/lib/documents/audit-column";
import type { DocumentStatus } from "@/lib/lifecycle";
import { DocumentRowActions } from "@/components/dashboard/ArchiveActions";
import { orgName } from "@/lib/config/org";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Documents" };
export const dynamic = "force-dynamic";

/* A row with no recipients is a draft nobody has been addressed on yet — say
   that, rather than printing a dash and leaving the reader to infer it. */
function recipientsSummary(names: string[]): string {
  if (names.length === 0) return "No recipients";
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

/**
 * The four statuses a document spends its life in, as the figures band counts
 * them (canon 7.1). Each figure is also the Status filter: one filter, two
 * ways in. Voided and expired are ends, not work, so they are counted in the
 * head sentence's total and filtered only through the list.
 */
const FIGURES: ReadonlyArray<{ status: DocumentStatus; name: string; detail: (n: number) => string }> = [
  { status: "pending", name: "Out for signature", detail: (n) => (n ? "Waiting on a signer" : "Nothing waiting") },
  { status: "completed", name: "Completed", detail: () => "Sealed, certificate attached" },
  { status: "draft", name: "Drafts", detail: (n) => (n ? "Not sent yet" : "Nothing in progress") },
  { status: "declined", name: "Declined", detail: (n) => (n ? "A signer said no: reply or send a new version" : "Nobody has declined") },
];
const STATUSES = new Set<string>(["draft", "pending", "completed", "declined", "voided", "expired"]);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; test?: string; owner?: string; level?: string; batch?: string; status?: string }>;
}) {
  const user = await requirePageUser();
  const params = await searchParams;
  // Two views, chosen from the sidebar: Documents (the default) and Templates.
  // Templates are only ever shown when asked for by name, so anything that is
  // not `template` — including a hand-typed param — is the Documents view.
  const kind: Kind = params.kind === "template" ? "template" : "document";
  // Spec §8: test documents are out of the list unless they are asked for,
  // the same default the API's include_test applies.
  // `?batch=` narrows the Documents view to what one bulk send made. The list's
  // own access rule still applies, so a batch id is never a way in to papers the
  // viewer could not already see. A batch's documents are shown test or not: the
  // sender asked for exactly those.
  const batch = kind === "document" && params.batch ? params.batch : "";
  const includeTest = params.test === "1" || batch !== "";
  const isAdmin = user.role === "admin";

  // The org's people, for the admin filter and for naming each row's owner.
  // A member's list is their own paper by definition, so neither is fetched.
  const people = isAdmin
    ? await db
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .orderBy(asc(users.name))
    : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  // `?owner=` is honoured only for an admin, and only for somebody real —
  // a member cannot widen their own view by typing one, and a stale id
  // silently means "everyone" rather than showing an empty list.
  const ownerParam = isAdmin && params.owner && byId.has(params.owner) ? params.owner : "";
  // The owner box is now purely a NARROWING filter — "whose paper" — for an
  // admin. What a person may see at all is the sharing ladder's answer, passed
  // as `viewer` and applied in SQL. Before migration 0015 the two were the same
  // thing: `ownerId = me` for a member and no filter for an admin WAS the
  // access rule, which is why a member could not be shown a colleague's
  // org-shared document even in principle.
  const ownerId = isAdmin ? ownerParam || undefined : undefined;
  const level = isVisibility(params.level) ? params.level : undefined;
  const docs = await listDocumentsWithRecipients(db, {
    kind,
    includeTest,
    ownerId,
    bulkBatchId: batch || undefined,
    viewer: { id: user.id, role: user.role, email: user.email },
  });
  // Every filter but status narrows what is counted; status picks from it, so
  // the figures keep counting the whole of the view they filter.
  const scoped = level ? docs.filter((d) => visibilityOf(d) === level) : docs;
  const status = kind === "document" && params.status && STATUSES.has(params.status) ? (params.status as DocumentStatus) : undefined;
  const visible = status ? scoped.filter((d) => d.status === status) : scoped;
  const count = (st: DocumentStatus) => scoped.filter((d) => d.status === st).length;
  // The org's default rung. A row at the default carries no sharing chip: the
  // same word on every line said nothing about any one of them, and the rule
  // itself is stated where it is set (Settings → Organization) and on each
  // document's own page.
  const { defaultSharing, reminderCadenceDays } = await getInstanceSettings(db);
  const isTemplateView = kind === "template";

  // Corsac's instrument (canon 8): the newest events that changed a document
  // in this view, under the now rule. Off the same rows the list shows, so it
  // never names a document the viewer cannot open. Templates have no
  // lifecycle, so their view has no column.
  const audit = isTemplateView ? null : await auditColumn(db, scoped.map((d) => d.id));
  // What was drawn from each template the viewer may delete or archive, said
  // before either: never for a row they only read.
  const usage = isTemplateView
    ? await templateUsage(db, visible.filter((d) => canAccessDocument(user, d)).map((d) => d.id))
    : null;
  const titleOf = new Map(scoped.map((d) => [d.id, d.title]));
  const loadedAt = new Date();

  const ownerOptions: OwnerOption[] = people.map((p) => ({
    id: p.id,
    label: shownAddress(p.email) && p.name ? `${p.name} (${p.email})` : personLabel(p.name, p.email),
    name: personLabel(p.name, p.email),
  }));

  // The query the figures' links carry along, so a figure keeps every other
  // filter and toggles only Status.
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) if (typeof value === "string" && value) query[key] = value;
  const filtered = Boolean(ownerParam || level || status);
  const declined = count("declined");
  // The head sentence is counted off the same rows as the figures, so the two
  // cannot disagree (canon 10).
  const description = isTemplateView
    ? `${plural(scoped.length, "template")}, each a document kept to reuse`
    : [
        plural(scoped.length, "document"),
        `${count("pending")} out for signature`,
        ...(declined ? [`${declined} declined ${declined === 1 ? "needs" : "need"} your reply`] : []),
      ].join(" · ");

  const auditCard = audit && (
    <Card>
      <CardHeader
        title="Audit trail"
        aside={<SyncState tone="saved" icon={<Icon name="shield-check" />}>Hash-chained</SyncState>}
      />
      <CardBody>
        <Timeline
          variant="audit"
          order="descending"
          now={{
            at: loadedAt.toISOString(),
            label: `now ${loadedAt.toISOString().slice(11, 16)} UTC`,
            detail: audit.events[0] ? `last event ${audit.events[0].at.toISOString().slice(11, 19)}` : undefined,
          }}
          empty="Nothing has happened to these documents yet."
        >
          {audit.events.map((e) => {
            const look = STATE_EVENT_LOOK[e.type];
            return (
              <TimelineEvent
                key={e.id}
                at={e.at.toISOString()}
                by={e.by ?? undefined}
                title={e.notEmailed ? NOT_EMAILED_VERB : look.verb}
                icon={<Icon name={look.icon} />}
                tone={look.tone}
              >
                <Link href={`/documents/${e.documentId}`}>{titleOf.get(e.documentId)}</Link>
              </TimelineEvent>
            );
          })}
        </Timeline>
      </CardBody>
      {audit.total > 0 && (
        <CardFooter>
          {audit.events.length < audit.total
            ? `The ${plural(audit.events.length, "newest event")} that changed a document's state. ${audit.total} in all on ${plural(scoped.length, "document")}; each document's page and verify link has its whole chain.`
            : `Every event that changed these documents' state. Each document's page and verify link has its whole chain.`}
        </CardFooter>
      )}
    </Card>
  );

  const table = (
    <Table
      caption={isTemplateView ? "Templates" : "Documents"}
      layout="fixed"
      // One line per document on a phone (canon 7.5): the title, then its
      // recipients and status after a dot on the line under it, the row's
      // actions at its end.
      stack="line"
      toolbar={
        <ToolbarBand label={isTemplateView ? "Filter templates" : "Filter documents"}>
          {/* One Filter button: owner (admins only), sharing level, status and
              the §8 test-documents switch as chips in its panel, the active
              ones as tokens beside it. */}
          <DocumentFilters
            kind={kind}
            includeTest={includeTest}
            owners={isAdmin ? ownerOptions : undefined}
            owner={ownerParam}
            level={level ?? ""}
            status={status ?? ""}
            batch={batch}
          />
        </ToolbarBand>
      }
    >
      <THead>
        <Tr>
          <Th>Title</Th>
          <Th width={220}>Recipients</Th>
          {/* A template has no lifecycle (it is always a draft, as the
              document page says), so its view has no Status column. */}
          {!isTemplateView && <Th width={170}>Status</Th>}
          <Th width={56}>
            <span className="fx-sr-only">Actions</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {visible.length === 0 ? (
          /* An empty list is the one screen with room to say what the
             surface is for, so it does. No button: Upload document (or New
             template) is the page's one filled control, a few rows up. */
          <TableEmpty
            columns={isTemplateView ? 3 : 4}
            filtered={filtered}
            title={filtered ? "Nothing matches these filters" : isTemplateView ? "No templates yet" : "No documents yet"}
            hint={
              filtered
                ? "Clear the filters beside the Filter button, or press a figure again, to see every document."
                : isTemplateView
                  ? "A template is a document you keep to reuse. Choose New template to start one from a PDF, or open a document you have already set up and choose Save as template; every draft made from it starts with the same fields."
                  : "Upload a PDF, place the signature fields, and send it. You get back a sealed copy and a verify link anyone can check without an account."
            }
          />
        ) : (
          visible.map((d) => {
            const names = d.recipients.map((r) => personLabel(r.name, r.email));
            const owner = byId.get(d.ownerId ?? "");
            const sharing = visibilityOf(d);
            const awaitingYou = d.status === "pending" && viewerSigningRow(d.recipients, user.email);
            // Reached only by a share: view access, so no Delete (its guard is the ladder's).
            const readOnly = !canAccessDocument(user, d);
            return (
              <Tr key={d.id} href={withBasePath(`/documents/${d.id}`)}>
                <Td>
                  <IdentCell
                    title={<Link href={`/documents/${d.id}`}>{d.title}</Link>}
                    titleText={d.title}
                    // Whose paper (an admin's list only: a member's would
                    // say the same name every line) and when it was made.
                    sub={
                      <>
                        {isAdmin && owner ? `${personLabel(owner.name, owner.email)} · ` : ""}
                        <time dateTime={d.createdAt.toISOString()}>
                          {d.createdAt.toLocaleDateString("en-GB", { dateStyle: "medium" })}
                        </time>
                      </>
                    }
                    // The sharing level only where it is not the org's
                    // default: a chip on every row said the same word
                    // thirty times and hid the two rows that differ.
                    flags={
                      d.testMode || awaitingYou || readOnly || sharing !== defaultSharing ? (
                        <>
                          {d.testMode && <Chip size="sm">Test</Chip>}
                          {awaitingYou && (
                            <Chip size="sm" tone="warning" data-testid="awaiting-you">
                              Awaiting you
                            </Chip>
                          )}
                          {readOnly && (
                            <Chip size="sm" icon={<Icon name="lock" />} title="Shared with you to read">
                              View only
                            </Chip>
                          )}
                          {sharing !== defaultSharing && (
                            <Chip size="sm" title={VISIBILITY_COPY[sharing].audience}>
                              {VISIBILITY_COPY[sharing].chip}
                            </Chip>
                          )}
                        </>
                      ) : undefined
                    }
                  />
                </Td>
                <Td label="Recipients" title={names.join(", ") || undefined}>
                  {recipientsSummary(names)}
                </Td>
                {!isTemplateView && (
                  <Td label="Status">
                    <Chip tone={statusChipTone(d.status)}>{statusChipLabel(d.status)}</Chip>
                  </Td>
                )}
                <Td>
                  <DocumentRowActions
                    docId={d.id}
                    title={d.title}
                    status={d.status}
                    template={isTemplateView}
                    readOnly={readOnly}
                    archived={false}
                    canRemove={!readOnly && canRemoveDocument(user, d)}
                    inUse={inUseWords(usage?.get(d.id))}
                  />
                </Td>
              </Tr>
            );
          })
        )}
      </TBody>
    </Table>
  );

  return (
    <main className={styles.main}>
      <HeadBand composition="collection" className={styles.band}>
        <PageHeader
          title={isTemplateView ? "Templates" : "Documents"}
          description={description}
          // Each view has its own upload: a PDF uploaded from Templates
          // becomes a template (#1065), so the template context is never lost.
          actions={
            <>
              {/* The Archive (0039): both kinds, put away and restorable. */}
              <Link href="/documents/archive" className="fx-btn">
                View archive
              </Link>
              {isTemplateView ? (
                <Link href="/documents/new?kind=template" className="fx-btn fx-btn-primary">
                  New template
                </Link>
              ) : (
                <Link href="/documents/new" className="fx-btn fx-btn-primary">
                  Upload document
                </Link>
              )}
            </>
          }
        />
        <ScopeLine scope={orgName()}>
          {isAdmin ? ", every document in the organization" : ", every document you can see"}
          {" · counted as this page loaded · "}
          {reminderCadenceDays > 0
            ? `a signer who has not signed is reminded every ${plural(reminderCadenceDays, "day")}`
            : "reminders are off"}
        </ScopeLine>
        {!isTemplateView && (
          <FiguresBand label="Document status">
            {FIGURES.map((f) => {
              const n = count(f.status);
              return (
                <Figure
                  key={f.status}
                  name={f.name}
                  value={n}
                  detail={f.detail(n)}
                  tone={n === 0 ? "plain" : f.status === "declined" ? "urgent" : f.status === "pending" ? "attention" : "plain"}
                  filterHref={`/documents${figureHref(query, "status", f.status)}`.replace(/\?$/, "")}
                  pressed={status === f.status}
                />
              );
            })}
          </FiguresBand>
        )}
      </HeadBand>
        {batch && (
          <p className={styles.muted} role="status">
            Showing the documents from one bulk send.{" "}
            <Link href={`/bulk/${batch}`}>See its progress</Link>
            {" or "}
            <Link href={listHref(kind, params.test === "1", ownerParam, level ?? "", "", status ?? "")}>show all documents</Link>.
          </p>
        )}

        {audit ? (
          <DetailLayout asideTitle="Audit trail" asideTitleHidden main={table} aside={auditCard} />
        ) : (
          table
        )}
    </main>
  );
}
