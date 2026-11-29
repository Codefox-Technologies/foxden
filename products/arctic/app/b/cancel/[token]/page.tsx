import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatDateTime } from "@codefox/shared/format";
import { Person } from "@brand/react/Avatar";
import { CardBody } from "@brand/react/Card";
import { Card } from "@brand/react/controls";
import { Facts } from "@brand/react/Frame";
import { Alert } from "@brand/react/Notice";
import { CancelBooking } from "@/components/booking/CancelBooking";
import { GuestShell } from "@/components/booking/GuestShell";
import { getBookingByCancelToken } from "@/lib/booking";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: { absolute: "Cancel a booking" }, robots: { index: false } };

/**
 * Where a booking's cancel link lands. The token is the entitlement; a dead
 * one 404s. Opening the page cancels nothing (a mail scanner opens links): the
 * button does.
 */
export default async function CancelBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const booking = await getBookingByCancelToken(token);
  if (!booking) notFound();
  const over = Date.parse(booking.endsAt) <= Date.now();
  // The zone the guest booked in, which is the one their invitation showed.
  const zone = booking.guestTimeZone ?? "UTC";

  return (
    <GuestShell orgId={booking.orgId} narrow>
      <Card>
        <CardBody>
        <div className="flex flex-col gap-5">
          <Person name={booking.hostName} size="md" />
          <h1 className="font-display text-2xl font-semibold text-balance">{booking.title}</h1>
          <Facts
            items={[
              { label: "When", value: `${formatDateTime(booking.startsAt, { timeZone: zone })}, ${zone.replace(/_/g, " ")} time` },
              { label: "Booked by", value: booking.guestName },
            ]}
          />
          {booking.status === "cancelled" ? (
            <Alert tone="info" title="This booking is already cancelled" />
          ) : over ? (
            <Alert tone="info" title="This meeting has already happened" />
          ) : (
            <CancelBooking token={token} hostName={booking.hostName} />
          )}
        </div>
        </CardBody>
      </Card>
    </GuestShell>
  );
}
