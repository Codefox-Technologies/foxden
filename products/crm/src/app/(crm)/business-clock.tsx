import { Globe2, Pencil } from "lucide-react";
import { businessClockChosen, businessHolidays, businessHours, businessTimeZone, businessWeek, phoneRegion, PHONE_REGIONS } from "@/config/env";
import { Popup } from "@/components/popup";
import { BusinessClockForm } from "./business-clock-form";
import { weekStartDay } from "@/common/week-start";
import { pickerZones } from "@/common/time-zone";
import { pickerRegions } from "@/common/phone-regions";

const onBox = (variable: string) => Boolean(process.env[variable]?.trim());

/**
 * The clock's dialog, wherever it is opened from: the Overview's banner,
 * Settings, or the pencil on a task's due date (Corwin: the working
 * week, hours and holidays are the workspace's, changed where they show).
 */
export function BusinessClockPopup({ label, defaultOpen, pencil }: { label: string; defaultOpen?: boolean; pencil?: boolean }) {
  const pinned = {
    timeZone: onBox("BUSINESS_TIMEZONE"),
    phoneRegion: onBox("PHONE_REGION"),
    week: onBox("BUSINESS_WEEK"),
    hours: onBox("BUSINESS_HOURS"),
    holidays: onBox("BUSINESS_HOLIDAYS"),
    weekStart: onBox("BUSINESS_WEEK_START"),
  };
  const look = pencil ? { variant: "icon" as const, icon: <Pencil className="size-3.5" aria-hidden />, ariaLabel: label } : { label };
  return (
    <Popup {...look} title="Business clock" defaultOpen={defaultOpen} dialogSize="lg"
      description="Where and when this team works. Changes apply to what is worked out from now on; dates already stored keep theirs.">
      <BusinessClockForm timeZone={businessTimeZone()} phoneRegion={phoneRegion().code} pinned={pinned}
        week={businessWeek()} hours={businessHours()} holidays={businessHolidays()} weekStart={weekStartDay()}
        zones={pickerZones(Intl.supportedValuesOf("timeZone"))} zoneChosen={businessClockChosen().timeZone} regions={pickerRegions(Object.keys(PHONE_REGIONS))} />
    </Popup>
  );
}

/**
 * One line on the Overview for an admin while nobody has chosen the clock
 * (Anselm): a fresh install runs on UTC with no dialling region, not on
 * Dubai, and says so until somebody picks.
 */
export function BusinessClockBanner({ admin }: { admin: boolean }) {
  const chosen = businessClockChosen();
  if (!admin || (chosen.timeZone && chosen.phoneRegion)) return null;
  const missing = [!chosen.timeZone && "business time zone (UTC for now)", !chosen.phoneRegion && "dialling region (none for now)"].filter(Boolean).join(" and ");
  return (
    <p role="status" className="fx-card flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm">
      <Globe2 className="size-4 shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
      <span className="min-w-0 flex-1">Your {missing} {chosen.timeZone || chosen.phoneRegion ? "is" : "are"} not set.</span>
      <BusinessClockPopup label="Pick" />
    </p>
  );
}
