import type { Metadata } from "next";
import styles from "@/components/dashboard/dashboard.module.css";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import NewDocumentForm from "./NewDocumentForm";

export const metadata: Metadata = { title: "New document" };

/** Session-guarded server shell: the head band (canon 4), then the centred upload card, a client child. */
export default async function NewDocumentPage() {
  await requirePageUser();
  return (
    <main className={styles.main}>
      <HeadBand composition="workspace" className={styles.band}>
        <PageHeader
          back={{ href: "/documents", label: "Documents" }}
          title="Upload document"
          description="Start a document from a PDF."
        />
      </HeadBand>
      <NewDocumentForm />
    </main>
  );
}
