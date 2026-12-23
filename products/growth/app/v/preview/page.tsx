import type { Metadata } from "next";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { readerCompany } from "@/lib/campaigns/reader";
import { WEB_COPY_PREVIEW } from "@/lib/campaigns/web-copy";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "View in your browser"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

export default async function WebCopyPreviewPage() {
  return <ReaderFrame company={await readerCompany(getDb())} title={WEB_COPY_PREVIEW.title} intro={WEB_COPY_PREVIEW.description} />;
}
