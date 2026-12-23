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
import { VISIBILITY_COPY } from "@codefox/shared/access";
import { canRemoveDocument, visibilityOf } from "@/lib/documents/visibility";
import { viewerSigningRow } from "@/lib/documents/viewer-turn";
import BatchProgress from "./BatchProgress";
import DocumentFilters, { type OwnerOption } from "./DocumentFilters";
import { listHref, type Kind } from "./list-href";
import NewDocumentDialog from "./NewDocumentDialog";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Icon } from "@/packages/brand/react/icons";
import { Tabs } from "@/packages/brand/react/Tabs";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import type { DocumentStatus } from "@/lib/lifecycle";
import { DocumentRowActions } from "@/components/dashboard/ArchiveActions";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const dynamic = "force-dynamic";

type Search = { kind?: string; test?: string; owner?: string; batch?: string; status?: string };

export async function generateMetadata({ searchParams }: { searchParams: Promise<Search> }): Promise<Metadata> {
  return { title: (await searchParams).kind === "template" ? "Templates" : "Documents" };
}

function recipientsSummary(names: string[]): string {
  if (names.length === 0) return "No recipients";
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

/** In the order a document lives them. The last two are drawn only while there are any. */
const STATUSES: readonly DocumentStatus[] = ["draft", "pending", "completed", "declined", "voided", "expired"];
const RARE = new Set<DocumentStatus>(["voided", "expired"]);
/** A document put away keeps its status, so this is not one of the six. */
const ARCHIVED = "archived";

const day = (d: Date) => d.toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePageUser();
  const params = await searchParams;
  // Anything that is not `template`, a hand-typed param included, is the Documents view.
  const kind: Kind = params.kind === "template" ? "template" : "document";
  const isTemplateView = kind === "template";
  // The list's own access rule still applies, so a batch id is never a way in to papers the viewer could not
  // already see.
  const batch = !isTemplateView && params.batch ? params.batch : "";
  // Test documents are out of the list unless asked for, the same default as the API's include_test.
  const includeTest = params.test === "1";
  const isAdmin = user.role === "admin";
  const archived = params.status === ARCHIVED;
  const status = isTemplateView ? undefined : STATUSES.find((s) => s === params.status);

  const people = isAdmin
    ? await db
        .select({ id: users.id, email: users.email, name: users.name })
        .from(users)
        .orderBy(asc(users.name))
    : [];
  const byId = new Map(people.map((p) => [p.id, p]));
  // Honoured only for a manager and a real person: a stale id means everyone. It narrows; what a person may see
  // at all is the sharing ladder's answer (`viewer`, in SQL).
  const owner = isAdmin && params.owner && byId.has(params.owner) ? params.owner : "";
  const read = (opts: { archived?: boolean; includeTest: boolean }) =>
    listDocumentsWithRecipients(db, {
      kind,
      ownerId: owner || undefined,
      bulkBatchId: batch || undefined,
      viewer: { id: user.id, role: user.role, email: user.email },
      ...opts,
    });
  // A batch's documents are shown test or not (the sender asked for exactly
  // those), and so are archived ones, which have nowhere else to be found.
  const live = await read({ includeTest: includeTest || batch !== "" });
  const visible = archived
    ? await read({ archived: true, includeTest: true })
    : status
      ? live.filter((d) => d.status === status)
      : live;
  const { defaultSharing } = await getInstanceSettings(db);

  // Never for a row the viewer only reads.
  const usage = isTemplateView
    ? await templateUsage(db, visible.filter((d) => canAccessDocument(user, d)).map((d) => d.id))
    : null;

  const ownerOptions: OwnerOption[] = people.map((p) => ({
    id: p.id,
    label: shownAddress(p.email) && p.name ? `${p.name} (${p.email})` : personLabel(p.name, p.email),
    name: personLabel(p.name, p.email),
  }));

  const tabs = [
    { value: "all", label: "All", count: live.length },
    ...(isTemplateView ? [] : STATUSES)
      .map((s) => ({ value: s as string, label: statusChipLabel(s), count: live.filter((d) => d.status === s).length, rare: RARE.has(s) }))
      .filter((t) => !t.rare || t.count > 0 || t.value === status)
      .map(({ rare: _rare, ...t }) => t),
    { value: ARCHIVED, label: "Archived" },
  ].map((t) => ({
    ...t,
    href: withBasePath(listHref(kind, { test: includeTest, owner, batch, status: t.value === "all" ? "" : t.value })),
  }));

  const empty = archived
    ? {
        title: isTemplateView ? "No archived templates" : "No archived documents",
        hint: "Archive one you are done with to take it out of your lists without deleting it. Restore puts it back as it was.",
      }
    : status || owner
      ? { title: "Nothing matches", hint: "Choose All, or clear the filter, to see everything." }
      : batch
        ? { title: "Nothing sent yet", hint: "Each row's document appears here as it goes out." }
        : isTemplateView
          ? {
              title: "No templates yet",
              hint: "A template is a document you keep to reuse. Choose New template to start one from a PDF, or open a document you have already set up and choose Save as template.",
            }
          : {
              title: "No documents yet",
              hint: "Upload a PDF, place the signature fields, and send it. You get back a sealed copy and a verify link anyone can check without an account.",
            };

  return (
    <main className={styles.main}>
      <HeadBand composition="collection" className={styles.band}>
        <PageHeader
          title={isTemplateView ? "Templates" : "Documents"}
          actions={<NewDocumentDialog key={kind} kind={kind} />}
        />
        <Tabs flush label={isTemplateView ? "Templates" : "Document status"} value={archived ? ARCHIVED : (status ?? "all")} items={tabs} />
      </HeadBand>
      {batch && (
        <div className={styles.aboveList}>
          <BatchProgress id={batch} viewer={user} />
        </div>
      )}
      <Table
        caption={isTemplateView ? "Templates" : "Documents"}
        layout="fixed"
        stack="line"
        toolbar={
          <ToolbarBand label={isTemplateView ? "Filter templates" : "Filter documents"}>
            <DocumentFilters
              kind={kind}
              includeTest={includeTest}
              owners={isAdmin ? ownerOptions : undefined}
              owner={owner}
              status={archived ? ARCHIVED : (status ?? "")}
              batch={batch}
            />
          </ToolbarBand>
        }
      >
        <THead>
          <Tr>
            <Th>Title</Th>
            <Th width={220}>Recipients</Th>
            {/* A template is always a draft, so its view has no Status column. */}
            {!isTemplateView && <Th width={170}>Status</Th>}
            <Th width={56}>
              <span className="fx-sr-only">Actions</span>
            </Th>
          </Tr>
        </THead>
        <TBody>
          {visible.length === 0 ? (
            <TableEmpty columns={isTemplateView ? 3 : 4} filtered={Boolean(status || owner)} {...empty} />
          ) : (
            visible.map((d) => {
              const names = d.recipients.map((r) => personLabel(r.name, r.email));
              const by = byId.get(d.ownerId ?? "");
              const sharing = visibilityOf(d);
              const awaitingYou = d.status === "pending" && viewerSigningRow(d.recipients, user.email);
              // Reached only by a share: view access, so no Delete (its guard is the ladder's).
              const readOnly = !canAccessDocument(user, d);
              const at = d.archivedAt ?? d.createdAt;
              return (
                <Tr key={d.id} href={withBasePath(`/documents/${d.id}`)}>
                  <Td>
                    <IdentCell
                      title={<Link href={`/documents/${d.id}`}>{d.title}</Link>}
                      titleText={d.title}
                      // A name only in a manager's list: a member's would say the same one on every line.
                      sub={
                        <>
                          {by ? `${personLabel(by.name, by.email)} · ` : ""}
                          {d.archivedAt ? "archived " : ""}
                          <time dateTime={at.toISOString()}>{day(at)}</time>
                        </>
                      }
                      // The sharing level only where it is not the org's default.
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
                      readOnly={readOnly}
                      archived={d.archivedAt !== null}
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
    </main>
  );
}
