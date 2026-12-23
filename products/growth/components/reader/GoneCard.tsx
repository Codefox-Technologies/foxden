import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";

/** Nothing about the link is read or recorded. */
export async function GoneCard({ title, description }: { title: string; description: string }) {
  return <ReaderFrame company={await readerCompany(getDb())} title={title} intro={description} />;
}
