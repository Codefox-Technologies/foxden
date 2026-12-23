import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { db } from "@/lib/db/client";
import { codesCannotArrive } from "@/lib/config/env";
import { resolveSlug } from "@/lib/directlink/service";
import DirectLinkForm from "./DirectLinkForm";

export const metadata: Metadata = { title: "Sign document" };

// The slug can be linked or unlinked at any time: never prerender or cache.
export const dynamic = "force-dynamic";

/** Nothing exists server-side until the emailed code verifies. */
export default async function DirectLinkPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const template = await resolveSlug(db, slug);
  if (!template) notFound();
  return <DirectLinkForm slug={slug} title={template.title} mailOff={codesCannotArrive()} />;
}
