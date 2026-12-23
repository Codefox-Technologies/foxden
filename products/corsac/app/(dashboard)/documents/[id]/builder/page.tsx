import type { Metadata } from "next";
import { personLabel } from "@/lib/guest-label";
import { notFound, redirect } from "next/navigation";
import BuilderCanvas, { type BuilderDoc } from "@/components/builder/BuilderCanvas";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { canRemoveDocument } from "@/lib/documents/visibility";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { mailIsOff } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { listContacts } from "@/lib/documents/contacts";
import { getDocumentDetail } from "@/lib/documents/queries";
import { mailSetupInAdmin } from "@/lib/config/in-admin";
import { TemplateKind } from "../TemplateParts";

export const metadata: Metadata = { title: "Builder" };
export const dynamic = "force-dynamic";

/** Drafts only: anything sent is no longer editable. */
export default async function BuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const detail = await getDocumentDetail(db, id);
  if (!detail || !canAccessDocument(user, detail.doc)) notFound();
  if (detail.doc.status !== "draft" || detail.doc.archivedAt) redirect(`/documents/${id}`);

  const doc: BuilderDoc = {
    id: detail.doc.id,
    title: detail.doc.title,
    kind: detail.doc.kind,
    pageCount: detail.doc.pageCount,
    ordering: detail.doc.ordering === "sequential" ? "sequential" : "parallel",
    emailSubject: detail.doc.emailSubject,
    emailMessage: detail.doc.emailMessage,
    otpRequired: detail.doc.otpRequired,
    signersMayDelegate: detail.doc.signersMayDelegate,
    expiresAt: detail.doc.expiresAt,
    canRemove: canRemoveDocument(user, detail.doc),
  };
  // Scoped to the signed-in user, never the whole instance.
  const contacts = await listContacts(db, user.id);
  return (
    <>
      {/* A template's builder keeps the rail on Templates. */}
      {detail.doc.kind === "template" && <TemplateKind />}
      <BuilderCanvas
      doc={doc}
      recipients={detail.recipients}
      fields={detail.fields}
      mailOff={mailIsOff()}
      mailSetupHref={mailSetupInAdmin()}
      currentUser={{ name: personLabel(user.name, user.email), email: user.email }}
      contacts={contacts.map((c) => ({ id: c.id, name: c.name, email: c.email }))}
      />
    </>
  );
}
