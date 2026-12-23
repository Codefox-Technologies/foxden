"use client";

import dynamic from "next/dynamic";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { DOCUMENT_MAX_BYTES, DOCUMENT_TITLE_MAX, pageWords } from "@/lib/social/document-limits";
import { sizeWords } from "@/lib/social/mp4";
import type { DocumentView } from "@/lib/social/documents";

/** Loaded only once a post carries a PDF. */
const GuidePdf = dynamic(() => import("@/components/guides/GuidePdf"), { ssr: false, loading: () => <p className="growth-muted">Loading the pages…</p> });

export type ComposerDocument = Pick<DocumentView, "id" | "name" | "bytes" | "pages" | "sha256">;

export const documentFileHref = (id: string) => `/api/social/documents/${id}/file`;

/** Its words when it is refused. */
export async function sendDocument(file: File): Promise<{ document: ComposerDocument } | { error: string }> {
  if (file.size > DOCUMENT_MAX_BYTES) return { error: "That PDF is over 100 MB, the most LinkedIn takes. Make it smaller." };
  const res = await fetch(`/api/social/documents?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file }).catch(() => null);
  const body = ((await res?.json().catch(() => ({}))) ?? {}) as { document?: ComposerDocument; error?: string };
  if (!res?.ok || !body.document) return { error: body.error ?? "The PDF could not be uploaded. Try again." };
  return { document: body.document };
}

/** The title is the post's network option, set here once for every LinkedIn account. */
export function DocumentCard({ document, title, linkedin, onTitle, onRemove }: {
  document: ComposerDocument;
  title: string;
  /** The title is asked for only when a LinkedIn account is chosen. */
  linkedin: boolean;
  onTitle: (title: string) => void;
  onRemove: () => void;
}) {
  return (
    <div className="growth-cmp-block growth-stack">
      <span className="growth-stack-tight">
        <b>
          <Icon name="file" /> {document.name}.pdf
        </b>
        <span className="growth-muted">
          {pageWords(document.pages)}, {sizeWords(document.bytes)}. LinkedIn shows it as a document people swipe through; no other network takes it.
        </span>
      </span>
      <GuidePdf src={documentFileHref(document.id)} label={`The PDF, ${document.name}`} />
      <Field label="Document title" hint={linkedin ? "LinkedIn shows it on the document, and needs one." : "Shown on the document where LinkedIn takes it."}>
        <Input value={title} onValueChange={onTitle} maxLength={DOCUMENT_TITLE_MAX} placeholder={document.name} />
      </Field>
      <span className="growth-actions">
        <a className={buttonClass({ size: "sm", variant: "ghost" })} href={documentFileHref(document.id)} download>
          <Icon name="download" /> Download
        </a>
        <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
          <Icon name="trash" /> Remove the PDF
        </Button>
      </span>
    </div>
  );
}
