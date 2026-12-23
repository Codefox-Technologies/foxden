import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Clock, Video } from "lucide-react";
import { Person } from "@brand/react/Avatar";
import { CardBody } from "@brand/react/Card";
import { Card } from "@brand/react/controls";
import { BookingPicker } from "@/components/booking/BookingPicker";
import { GuestShell } from "@/components/booking/GuestShell";
import { getPublicBookingType } from "@/lib/booking";
import { answeredAForm, fennecGuest, fennecRefOf } from "@/lib/booking-fennec";
import { bookingLookAllowed } from "@/lib/booking-guard";
import { orgBrand } from "@/lib/org-brand";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const found = await getPublicBookingType(slug);
  const b = await orgBrand(found?.type.orgId);
  return {
    title: { absolute: found ? `${found.type.title} with ${found.host.name} · ${b.name}` : `Booking · ${b.name}` },
    icons: { icon: b.mark },
    // A person's link is theirs to hand out, not a search result.
    robots: { index: false },
  };
}

/**
 * Public. A link that is off, deleted or whose owner has left 404s, so a stale address confirms nothing.
 * With a Fennec reference (`?ref=`) the page is told that somebody is known and never who: the link may have
 * been forwarded.
 */
export default async function BookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ref?: string | string[] }>;
}) {
  const { slug } = await params;
  // Guessing addresses is limited, and answered like a link that is not there.
  if (!bookingLookAllowed(await headers())) notFound();
  const found = await getPublicBookingType(slug);
  if (!found) notFound();
  const { type, host } = found;
  const ref = fennecRefOf((await searchParams).ref);
  // Somebody who has just answered a form: their lead reaches Fennec while they pick a time, so it is asked when they book.
  const known = ref === null ? false : answeredAForm(ref) ? "form" : (await fennecGuest(ref)) !== null;

  return (
    <GuestShell orgId={type.orgId}>
      <Card>
        <CardBody>
        <div className="grid gap-8 md:grid-cols-3">
          <div className="flex flex-col gap-4">
            <Person name={host.name} size="md" />
            <h1 className="font-display text-2xl font-semibold text-balance">{type.title}</h1>
            <ul className="flex flex-col gap-2 text-muted-foreground">
              <li className="flex items-center gap-2">
                <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
                {type.durationMin} minutes
              </li>
              <li className="flex items-center gap-2">
                <Video className="h-4 w-4 shrink-0" aria-hidden="true" />
                Video call, the link comes with your invitation
              </li>
            </ul>
            {type.description && <p className="whitespace-pre-line">{type.description}</p>}
          </div>
          <div className="md:col-span-2">
            <BookingPicker slug={type.slug} durationMin={type.durationMin} horizonDays={type.horizonDays} hostName={host.name} known={known} />
          </div>
        </div>
        </CardBody>
      </Card>
    </GuestShell>
  );
}
