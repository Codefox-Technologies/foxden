import type { Metadata } from "next";
import { renderPublic, type PublicSearchParams } from "../view";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Shared view", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };

/** Framed only by the sites the link names (proxy.ts). */
export default async function PublicEmbedPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: PublicSearchParams }) {
  return renderPublic((await params).token, await searchParams, true);
}
