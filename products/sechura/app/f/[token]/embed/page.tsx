import type { Metadata } from "next";
import { renderPublicForm, type FormSearchParams } from "../view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Form", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** A form link's embeddable page: framed only by the sites its admin names, or any site (proxy.ts). */
export default async function PublicFormEmbedPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: FormSearchParams }) {
  return renderPublicForm((await params).token, await searchParams, true);
}
