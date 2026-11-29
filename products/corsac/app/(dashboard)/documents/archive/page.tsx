import type { Metadata } from "next";
import { personLabel } from "@/lib/guest-label";
import { inArray } from "drizzle-orm";
import Link from "next/link";
import { DocumentRowActions } from "@/components/dashboard/ArchiveActions";
import styles from "@/components/dashboard/dashboard.module.css";
import { statusChipLabel, statusChipTone } from "@/components/dashboard/status";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { canRemoveDocument } from "@/lib/documents/visibility";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { listDocumentsWithRecipients } from "@/lib/documents/queries";
import { templateUsage } from "@/lib/documents/templates";
import { inUseWords } from "@/lib/documents/template-view";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Archive" };
export const dynamic = "force-dynamic";

const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The Archive (0039): documents and templates put away, newest first by when
 * they were made, under the same sharing ladder as the Documents list. Each
 * row restores, or is deleted for good. Test documents are here too: an
 * archived one has nowhere else to be found.
 */
export default async function ArchivePage() {
  const user = await requirePageUser();
  const docs = await listDocumentsWithRecipients(db, {
    archived: true,
    includeTest: true,
    viewer: { id: user.id, role: user.role, email: user.email },
  });
  const byIds = [...new Set(docs.map((d) => d.archivedBy).filter((id): id is string => !!id))];
  const people = byIds.length
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, byIds))
    : [];
  const nameOf = new Map(people.map((p) => [p.id, personLabel(p.name, p.email)]));
  // An archived template an integration still draws from says so before Delete permanently.
  const usage = await templateUsage(
    db,
    docs.filter((d) => d.kind === "template" && canAccessDocument(user, d)).map((d) => d.id),
  );

  return (
    <main className={styles.main}>
      <HeadBand composition="collection" className={styles.band}>
        <PageHeader
          back={{ href: "/documents", label: "Documents" }}
          title="Archive"
          description={`${docs.length} archived · out of your lists until you restore ${docs.length === 1 ? "it" : "them"}`}
        />
      </HeadBand>
      <Table caption="Archive" layout="fixed" stack="line">
        <THead>
          <Tr>
            <Th>Title</Th>
            <Th width={170}>Status</Th>
            <Th width={200}>Archived</Th>
            <Th width={56}>
              <span className="fx-sr-only">Actions</span>
            </Th>
          </Tr>
        </THead>
        <TBody>
          {docs.length === 0 ? (
            <TableEmpty
              columns={4}
              title="Nothing archived"
              hint="Archive a document or template you are done with to take it out of your lists without deleting it. Restore puts it back as it was; Delete permanently removes it for good."
            />
          ) : (
            docs.map((d) => {
              const template = d.kind === "template";
              const by = d.archivedBy ? nameOf.get(d.archivedBy) : undefined;
              return (
                <Tr key={d.id} href={withBasePath(`/documents/${d.id}`)}>
                  <Td>
                    <IdentCell
                      title={<Link href={`/documents/${d.id}`}>{d.title}</Link>}
                      titleText={d.title}
                      sub={template ? "Template" : "Document"}
                      flags={d.testMode ? <Chip size="sm">Test</Chip> : undefined}
                    />
                  </Td>
                  <Td label="Status">
                    {template ? (
                      <Chip icon={<Icon name="layout-template" />}>Template</Chip>
                    ) : (
                      <Chip tone={statusChipTone(d.status)}>{statusChipLabel(d.status)}</Chip>
                    )}
                  </Td>
                  <Td label="Archived">
                    {d.archivedAt && <time dateTime={d.archivedAt.toISOString()}>{day(d.archivedAt)}</time>}
                    {by ? ` by ${by}` : ""}
                  </Td>
                  <Td>
                    <DocumentRowActions
                      docId={d.id}
                      title={d.title}
                      status={d.status}
                      template={template}
                      readOnly={!canAccessDocument(user, d)}
                      archived
                      canRemove={canAccessDocument(user, d) && canRemoveDocument(user, d)}
                      inUse={inUseWords(usage.get(d.id))}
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
