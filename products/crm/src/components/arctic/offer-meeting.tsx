import { CalendarPlus } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Popup } from "@/components/popup";
import { requireUser } from "@/lib/session";
import { arcticPeer, type BookingRecord } from "@/modules/integrations/arctic/booking";
import { OfferMeetingBody } from "./offer-meeting-body";

/** Nothing at all while Arctic is not connected. */
export async function OfferMeeting({ record }: { record: BookingRecord }) {
  if (!arcticPeer()) return null;
  const [t, user] = await Promise.all([getTranslations("offerMeeting"), requireUser()]);
  return (
    <Popup size="default" icon={<CalendarPlus className="size-4" aria-hidden />} label={t("button")} title={t("button")}>
      <OfferMeetingBody record={record} sender={user.name ?? ""} />
    </Popup>
  );
}
