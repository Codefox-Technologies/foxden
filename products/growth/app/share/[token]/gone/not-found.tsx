import type { Metadata } from "next";
import { DeadLink } from "@/components/reader/DeadLink";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Results"), robots: { index: false, follow: false } };
}

/** "This link does not work" is true of an unknown and an ended one alike. */
export default async function ShareGoneCard() {
  const company = await readerCompany(getDb());
  return <DeadLink company={company} next="shared" />;
}
