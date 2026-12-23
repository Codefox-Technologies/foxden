import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { getSessionCtx } from "@/lib/auth";
import { bookingHome } from "@/lib/booking";

export const metadata: Metadata = { title: "Booked meeting" };
export const dynamic = "force-dynamic";

/**
 * Fennec's records link here. Anybody but the host reads why there is nothing to open, and nothing about the
 * meeting.
 */
export default async function BookedMeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSessionCtx();
  if (!ctx) redirect("/signin");
  const home = await bookingHome((await params).id, ctx);
  if (home) redirect(home);
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl items-center justify-center px-4">
      <EmptyState
        headingLevel={2}
        title="This meeting is not shared with you"
        hint="It is in the calendar of the person it was booked with. Ask them to share it."
        action={
          <Link href="/" className={buttonClass({ size: "sm" })}>
            Back to your meetings
          </Link>
        }
      />
    </main>
  );
}
