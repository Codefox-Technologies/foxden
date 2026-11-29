import type { Metadata } from "next";
import Link from "next/link";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Figure, FiguresBand } from "@/packages/brand/react/Figures";
import { Facts, HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { notFound } from "next/navigation";
import styles from "@/components/dashboard/dashboard.module.css";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { batchNotEmailed, getBatchProgress } from "@/lib/bulk/service";
import { mailIsOff } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { formatDateTime } from "@codefox/shared/format";
import { mailSetupInAdmin } from "@/lib/config/in-admin";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";

export const metadata: Metadata = { title: "Bulk send" };
export const dynamic = "force-dynamic";

/**
 * A bulk send's progress. The counts come from the documents themselves (sent,
 * completed) and from the rows that never became one (failed), so the page is
 * the same truth the list shows. While rows are still queued it re-reads itself.
 */
export default async function BulkBatchPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const b = await getBatchProgress(db, id);
  const notEmailed = await batchNotEmailed(db, id);
  // The creator and admins; anyone else gets the same answer as a missing id.
  if (!b || (b.createdBy !== user.id && user.role !== "admin")) notFound();

  const started = formatDateTime(b.createdAt, { timeZone: "UTC", zone: true });
  return (
    <main className={styles.main}>
      <AutoRefresh active={b.pending > 0} />
      <HeadBand composition="collection" className={styles.band}>
        <PageHeader
          back={{ href: "/documents?kind=template", label: "Templates" }}
          title={`Bulk send: ${b.title}`}
          state={
            b.pending > 0 ? (
              <Chip tone="info" icon={<Icon name="clock" />}>In progress</Chip>
            ) : (
              <Chip tone={b.failed > 0 ? "warning" : "success"} icon={<Icon name={b.failed > 0 ? "alert" : "circle-check"} />}>
                Finished
              </Chip>
            )
          }
          description={`${b.total} ${b.total === 1 ? "row" : "rows"} · ${b.sent - notEmailed} sent${notEmailed ? ` · ${notEmailed} not emailed` : ""} · ${b.completed} completed${b.failed ? ` · ${b.failed} could not be sent` : ""}`}
          actions={
            <Link href={`/documents?batch=${b.id}`} className="fx-btn fx-btn-primary">
              View the documents
            </Link>
          }
        />
        <ScopeLine scope="This bulk send">
          {`, started ${started} · each document is made and sent in the background${b.pending > 0 ? ", so this page reads itself again until it is done" : ""}`}
        </ScopeLine>
        <FiguresBand label="Bulk send progress">
          <Figure name="Sent" value={b.sent - notEmailed} detail={notEmailed ? `${notEmailed} more not emailed` : "Out for signature or done"} />
          <Figure name="Completed" value={b.completed} detail="Signed and sealed" />
          <Figure name="Waiting" value={b.pending} detail={b.pending ? "Still to be made" : "Nothing queued"} tone={b.pending ? "attention" : "plain"} />
          <Figure name="Failed" value={b.failed} detail={b.failed ? "Rows that could not be sent" : "Every row went out"} tone={b.failed ? "urgent" : "plain"} />
        </FiguresBand>
      </HeadBand>

      {notEmailed > 0 && (
        <div className={styles.narrowColumn}>
          <Alert tone="warning" live="off" title={`${notEmailed} ${notEmailed === 1 ? "document was" : "documents were"} not emailed`}>
            Mail was off when they went out. Each is open for signature: open a document and use Copy signing link to
            pass it on yourself.{" "}
            {mailIsOff() ? (
              <MailOffHowTo adminHref={mailSetupInAdmin()} />
            ) : (
              "Mail is on now, so you can resend from each document instead."
            )}
          </Alert>
        </div>
      )}

      {b.failures.length > 0 && (
        <div className={styles.narrowColumn}>
          <Card>
            <CardHeader title="Rows that could not be sent" count={b.failures.length} />
            <CardBody>
              <Facts items={b.failures.map((f) => ({ label: `Row ${f.row}`, value: f.error }))} />
            </CardBody>
          </Card>
        </div>
      )}
    </main>
  );
}
