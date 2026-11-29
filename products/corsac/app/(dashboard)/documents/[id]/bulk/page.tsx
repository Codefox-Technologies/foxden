import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import BulkSendForm from "@/components/dashboard/BulkSendForm";
import styles from "@/components/dashboard/dashboard.module.css";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { BULK_MAX_ROWS, expectedColumns } from "@/lib/bulk/csv";
import { templateShape } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";
import { getDocument } from "@/lib/documents/service";
import { playgroundOn } from "@/lib/playground";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";

export const metadata: Metadata = { title: "Bulk send" };
export const dynamic = "force-dynamic";

/** Bulk send for one template: a CSV in, one separate document per row out. */
export default async function BulkSendPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const tpl = await getDocument(db, id);
  // No bulk send on the playground (lib/playground.ts): every row would be somebody else.
  if (!tpl || tpl.deletedAt || tpl.kind !== "template" || !canAccessDocument(user, tpl) || playgroundOn()) notFound();
  if (tpl.archivedAt) redirect(`/documents/${tpl.id}`);
  const shape = await templateShape(db, id);
  const { roleColumns, prefillColumns } = expectedColumns(shape);
  const header = [
    "Title",
    ...roleColumns.flatMap((r) => [r.name, r.email]),
    ...prefillColumns.map((p) => p.header),
  ].join(",");

  return (
    <main className={styles.main}>
      <HeadBand composition="workspace" className={styles.band}>
        <PageHeader
          back={{ href: `/documents/${id}`, label: tpl.title }}
          title={`Bulk send: ${tpl.title}`}
          description={`A CSV in, one separate document for each row out, up to ${BULK_MAX_ROWS} rows.`}
        />
      </HeadBand>
      <div className={styles.narrowColumn}>
        <Card>
          <CardHeader title="Send one document to each person on a list" />
          <CardBody>
            <BulkSendForm
              templateId={id}
              header={header}
              maxRows={BULK_MAX_ROWS}
              prefillLabels={prefillColumns.map((p) => p.label)}
            />
          </CardBody>
        </Card>
      </div>
    </main>
  );
}
