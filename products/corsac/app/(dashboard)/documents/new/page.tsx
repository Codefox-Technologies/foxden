import type { Metadata } from "next";
import styles from "@/components/dashboard/dashboard.module.css";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import NewDocumentForm from "./NewDocumentForm";

export const metadata: Metadata = { title: "New document" };

/**
 * Session-guarded server shell: the head band (canon 4), then the centred upload card, a client child.
 * `?kind=template` is Templates' own upload (#1065): the PDF becomes a template, and the page stays in Templates.
 */
export default async function NewDocumentPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  await requirePageUser();
  const template = (await searchParams).kind === "template";
  return (
    <main className={styles.main}>
      <HeadBand composition="workspace" className={styles.band}>
        <PageHeader
          back={template ? { href: "/documents?kind=template", label: "Templates" } : { href: "/documents", label: "Documents" }}
          title={template ? "New template" : "Upload document"}
          description={template ? "Start a template from a PDF: every draft made from it starts with its pages, roles and fields." : "Start a document from a PDF."}
        />
      </HeadBand>
      <NewDocumentForm kind={template ? "template" : "document"} />
    </main>
  );
}
