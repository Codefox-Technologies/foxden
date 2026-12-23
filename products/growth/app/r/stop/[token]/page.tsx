import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { Button } from "@/packages/brand/react/controls";
import { DeadLink } from "@/components/reader/DeadLink";
import { ReaderFrame } from "@/components/reader/ReaderFrame";
import { READER_COPY, readerCompany } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { customerMetadata } from "@/lib/public/company-card";
import { readStop, stopMayAsk } from "@/lib/results-reports/stop";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Stop these emails"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";

/**
 * Opening it changes nothing (a mail scanner opens links too): the button posts. It shows the mail's name and
 * the masked address only. No session is read or made here.
 */
export default async function StopPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const company = await readerCompany(db);
  if (!stopMayAsk(firstHopClientIp(await headers()) ?? null)) return <ReaderFrame company={company} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  const view = await readStop(db, token);
  const foot = `This page is ${company.name}'s, for the Results emails they send. It never asks for a password or a payment.`;
  if (!view) return <DeadLink company={company} />;
  if (view.stopped) return <ReaderFrame company={company} title="These emails are stopped" intro={`${view.mail} no longer comes to ${view.who}.`} mark="check" />;
  return (
    <ReaderFrame company={company} title={`Stop the ${view.mail} emails?`} intro={`They stop at once, for ${view.who}. Nothing else changes.`} foot={foot}>
      <form method="post" action={`/r/stop/${encodeURIComponent(token)}`} className="growth-reader-form">
        <input type="hidden" name="from" value="page" />
        <Button type="submit" variant="primary" block>
          Stop
        </Button>
      </form>
    </ReaderFrame>
  );
}
