import type { Metadata } from "next";
import { headers } from "next/headers";
import { firstHopClientIp } from "@codefox/shared/http/client-ip.ts";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { ReaderFrame, readerFoot } from "@/components/reader/ReaderFrame";
import { DeadLink } from "@/components/reader/DeadLink";
import { ReaderAddress } from "@/components/reader/ReaderAddress";
import { endingOn, READER_COPY, readerCompany, readerMayView } from "@/lib/campaigns/reader";
import { getDb } from "@/lib/db/client";
import { readStop } from "@/lib/outbound/optout";
import { customerMetadata } from "@/lib/public/company-card";

export async function generateMetadata(): Promise<Metadata> {
  return { ...customerMetadata(await readerCompany(getDb()), "Stop hearing from us"), robots: { index: false, follow: false } };
}
export const dynamic = "force-dynamic";


/**
 * Opening it changes nothing: the button does it. A mail app's one-click posts to this same address, and
 * `lib/public/paths.ts` hands that POST on. No session is read or made here.
 */
export default async function StopPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const company = await readerCompany(db);
  if (!readerMayView(firstHopClientIp(await headers()) ?? "unknown")) {
    return <ReaderFrame company={company} title={READER_COPY.tooMany.title} intro={READER_COPY.tooMany.body} />;
  }
  const view = await readStop(db, token);
  // A token this server never signed: the link does not work, which says nothing of who is on the list.
  if (!view) return <DeadLink company={company} />;
  if (!view.email) {
    return <ReaderFrame company={company} title={READER_COPY.gone.title} intro={READER_COPY.gone.body(company.name)} />;
  }
  if (view.stopped) {
    return <ReaderFrame company={company} title="You will not hear from us again" intro={`Nothing more will be sent to ${view.email} from ${endingOn(company.name)}`} mark="check" />;
  }
  return (
    <ReaderFrame company={company} title={`Stop hearing from ${company.name}?`} intro={`No more emails from ${endingOn(company.name)} One press, and nobody there writes to you again.`} foot={readerFoot(company)}>
      <form method="post" action={`/api/public/outreach-stop/${encodeURIComponent(token)}`} className="growth-reader-form">
        <input type="hidden" name="from" value="page" />
        <ReaderAddress email={view.email} />
        <ScreenSubmit pendingLabel="Stopping…">Stop hearing from us</ScreenSubmit>
      </form>
    </ReaderFrame>
  );
}
