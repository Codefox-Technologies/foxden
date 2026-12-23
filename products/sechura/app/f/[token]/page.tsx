import type { Metadata } from "next";
import { renderPublicForm, type FormSearchParams } from "./view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Form", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function PublicFormPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: FormSearchParams }) {
  return renderPublicForm((await params).token, await searchParams, false);
}
