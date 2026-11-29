import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { getBuilderFormName, getBuilderSnapshot } from "@/lib/forms/admin";
import { LogicEditor } from "./LogicEditor";

export const metadata: Metadata = { title: "Logic" };

export const dynamic = "force-dynamic";

export default async function LogicPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/logic`);

  const [initial, formName] = await Promise.all([
    getBuilderSnapshot(id),
    getBuilderFormName(id),
  ]);
  if (!initial || formName === null) notFound();

  return <LogicEditor formId={id} formName={formName} initial={initial} />;
}
