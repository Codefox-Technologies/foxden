import type { Metadata } from "next";
import { DeadLink } from "@/components/reader/DeadLink";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Link not available"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * Only a token this server did not sign reaches this page (`proxy.ts` takes the good ones). Never a redirect,
 * and nothing about the link is read or recorded.
 */
export default async function LinkGonePage() {
  return <DeadLink company={await readerCompany(getDb())} />;
}
