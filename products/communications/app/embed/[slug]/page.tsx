import { notFound } from "next/navigation";
import { VisitorChat } from "@/components/VisitorChat";
import { getDatabase } from "@/lib/db/client";
import { embedForSlug, instanceOrigin } from "@/lib/embed/settings";
import { emailAvailable } from "@/lib/email/transport";
import { captchaSiteKey } from "@/lib/http/captcha";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

// A surface on someone else's page: the tab carries the operator's title, never the product's.
export async function generateMetadata({ params }: Props) {
  const { slug } = await params;
  const embed = await embedForSlug(getDatabase(), slug);
  return { title: { absolute: embed?.appearance.title ?? "Chat" }, robots: { index: false, follow: false } };
}

export default async function EmbedFrame({ params }: Props) {
  const { slug } = await params;
  const embed = await embedForSlug(getDatabase(), slug);
  if (!embed) notFound();
  return (
    <VisitorChat key={embed.slug} slug={embed.slug} appearance={embed.appearance} embedded allowedOrigins={embed.settings.allowedOrigins} instanceOrigin={instanceOrigin()} captchaSiteKey={captchaSiteKey()} emailUpdates={emailAvailable()} />
  );
}
