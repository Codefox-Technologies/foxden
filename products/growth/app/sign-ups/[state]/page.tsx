import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { PUBLIC_FORM_COPY } from "@/lib/forms/words";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ state: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const WORDS = { paused: PUBLIC_FORM_COPY.closed, closed: PUBLIC_FORM_COPY.archived, busy: PUBLIC_FORM_COPY.tooMany } as const;

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * It says nothing of which form it was. Framable, so a page's frame shows it in place of the form (headers in
 * `lib/public/paths.ts`).
 */
export default async function SignUpStatePage({ params, searchParams }: Props) {
  const { state } = await params;
  if (!(state in WORDS)) notFound();
  const embed = (await searchParams).embed === "1";
  const company = await readerCompany(getDb());
  const words = WORDS[state as keyof typeof WORDS];
  return <ReaderFrame company={company} title={words.title} intro={words.body} embed={embed} />;
}
