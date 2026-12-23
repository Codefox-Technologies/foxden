import type { Metadata } from "next";
import { GoneCard } from "@/components/reader/GoneCard";
import { readerCompany } from "@/lib/campaigns/reader";
import { WEB_COPY_GONE } from "@/lib/campaigns/web-copy";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Not available"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/** Nothing is read about the link. */
export default function WebCopyGonePage() {
  return <GoneCard title={WEB_COPY_GONE.title} description={WEB_COPY_GONE.description} />;
}
