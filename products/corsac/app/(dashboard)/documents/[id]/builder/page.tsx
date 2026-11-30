import type { Metadata } from "next";
import { personLabel } from "@/lib/guest-label";
import { notFound, redirect } from "next/navigation";
import BuilderCanvas, { type BuilderDoc } from "@/components/builder/BuilderCanvas";
import { aiReady } from "@/lib/ai/client";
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

/** The authoring surface. Drafts only — anything sent is no longer editable. */
export default async function BuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const detail = await getDocumentDetail(db, id);
  if (!detail || !canAccessDocument(user, detail.doc)) notFound();
  // Archived (0039): read-only until it is restored.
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
    reminderCadenceDays: detail.doc.reminderCadenceDays,
    reminderCap: detail.doc.reminderCap,
    expiresAt: detail.doc.expiresAt,
    canRemove: canRemoveDocument(user, detail.doc),
  };
  // The sender's address book (0014) — every past recipient, offered as a
  // pick in the add form so the second document to the same person needs no
  // retyping. Scoped to the signed-in user, never the whole instance.
  const contacts = await listContacts(db, user.id);
  // Resolved here, not in the panel: the client is server-only (it holds the
  // signing secret), and a self-hosted instance should not ship the control at
  // all rather than render one that always answers "no suggestion". Asked on
  // the suggestion's own tier, so a fresh Admin with no key draws nothing.
  const suggestionsAvailable = await aiReady("fast");
  return (
    <>
      {/* A template's builder is inside Templates: the rail stays there (#1047). */}
      {detail.doc.kind === "template" && <TemplateKind />}
      <BuilderCanvas
      doc={doc}
      recipients={detail.recipients}
      fields={detail.fields}
      suggestionsAvailable={suggestionsAvailable}
      mailOff={mailIsOff()}
      mailSetupHref={mailSetupInAdmin()}
      currentUser={{ name: personLabel(user.name, user.email), email: user.email }}
      contacts={contacts.map((c) => ({ id: c.id, name: c.name, email: c.email }))}
      />
    </>
  );
}
