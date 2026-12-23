import Link from "next/link";
import styles from "@/components/dashboard/dashboard.module.css";
import MailOffHowTo from "@/components/dashboard/MailOffHowTo";
import StuckWork from "@/components/dashboard/StuckWork";
import { batchNotEmailed, getBatchProgress } from "@/lib/bulk/service";
import { mailIsOff } from "@/lib/config/env";
import { mailSetupInAdmin } from "@/lib/config/in-admin";
import { db } from "@/lib/db/client";
import { stuckWork } from "@/lib/jobs/stuck";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { Alert } from "@/packages/brand/react/Notice";
import type { Role } from "@codefox/shared/access";

/**
 * The send's own words are its creator's and the managers'; anyone else sees only the documents they could
 * already see.
 */
export default async function BatchProgress({ id, viewer }: { id: string; viewer: { id: string; role: Role } }) {
  const b = await getBatchProgress(db, id);
  const mine = b && (b.createdBy === viewer.id || viewer.role === "admin") ? b : null;
  const notEmailed = mine ? await batchNotEmailed(db, id) : 0;
  const stuck = mine ? await stuckWork(db, { batchId: id }) : [];
  const all = (
    <Link href="/documents" className="fx-btn fx-btn-sm">
      Show all documents
    </Link>
  );
  if (!mine) return <Alert tone="info" size="sm" live="off" action={all}>Showing the documents from one bulk send.</Alert>;
  return (
    <div className={styles.recordStack}>
      <AutoRefresh active={mine.pending > 0} />
      <Alert
        tone={mine.pending > 0 ? "info" : mine.failed > 0 ? "warning" : "success"}
        live="off"
        title={`Bulk send: ${mine.title}`}
        action={all}
      >
        {`${mine.sent} of ${mine.total} sent`}
        {mine.pending > 0 ? `, ${mine.pending} still to go. This page updates itself.` : mine.failed > 0 ? "." : ". Every row went out."}
      </Alert>
      {stuck.length > 0 && <StuckWork subject={{ batchId: id }} undone={stuck.map((w) => w.undone)} />}
      {notEmailed > 0 && (
        <Alert tone="warning" live="off" title={`${notEmailed} ${notEmailed === 1 ? "document was" : "documents were"} not emailed`}>
          Mail was off when they went out. Each is open for signature: open a document and use Copy signing link to pass it
          on yourself.{" "}
          {mailIsOff() ? (
            <MailOffHowTo adminHref={mailSetupInAdmin()} />
          ) : (
            "Mail is on now, so you can resend from each document instead."
          )}
        </Alert>
      )}
      {mine.failures.length > 0 && (
        <Alert tone="danger" live="off" title={`${mine.failures.length} ${mine.failures.length === 1 ? "row" : "rows"} could not be sent`}>
          <ul>
            {mine.failures.map((f) => (
              <li key={f.row}>{`Row ${f.row}: ${f.error}`}</li>
            ))}
          </ul>
        </Alert>
      )}
    </div>
  );
}
