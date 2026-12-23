import type { Metadata } from "next";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { REFERRAL_COPY } from "@/lib/feedback/words";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "A link to share"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}
export const dynamic = "force-dynamic";

/**
 * A good link never reaches this page (the proxy sends it on). What is left is `/r/preview` and a link that does
 * not work. No session, no cookie, nothing recorded.
 */
export default async function ReferralLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const company = await readerCompany(getDb());
  if ((await params).token === "preview") return <ReaderFrame company={company} title="This is a preview" intro={REFERRAL_COPY.previewIntro} />;
  return <DeadLink company={company} />;
}
