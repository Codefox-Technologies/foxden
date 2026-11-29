"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@brand/react/controls";
import type { ActionState } from "@codefox/shared/http/action";
import { ModalFooter } from "@/components/modal";
import { setBusinessClockAction } from "./business-clock-actions";
import { weekdaysInOrder } from "@/common/week-start";
import { regionName } from "@/common/phone-regions";

/** By weekday number (0 Sunday), drawn from the day the week starts on. */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const checkCls = "size-4 shrink-0 accent-[var(--fx-accent-fill)]";

/**
 * The instance's business clock: the time zone, the dialling region, and since
 * the working week, hours and holidays (Corwin, Decisions 8 and 9), and
 * the day the week starts on. A field the box sets
 * (BUSINESS_TIMEZONE, PHONE_REGION, BUSINESS_WEEK, BUSINESS_HOURS,
 * BUSINESS_HOLIDAYS, BUSINESS_WEEK_START) is shown as text: it is changed there.
 */
export function BusinessClockForm({ timeZone, phoneRegion, week, hours, holidays, weekStart, zones, zoneChosen, regions, pinned }: {
  timeZone: string;
  /** Whether anybody picked the zone; until then the picker starts on the browser's own. */
  zoneChosen?: boolean;
  phoneRegion: string;
  week: number[];
  hours: { start: string; end: string };
  holidays: string[];
  weekStart: number;
  zones: string[];
  regions: string[];
  pinned: { timeZone: boolean; phoneRegion: boolean; week: boolean; hours: boolean; holidays: boolean; weekStart: boolean };
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setBusinessClockAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("clockSaved"));
  const onServer = (variable: string) => `Set on the server (${variable}).`;
  // Nobody has picked a zone yet: offer the one this browser is in, read after
  // mount so the server's render and the first client render agree.
  const [zone, setZone] = useState(timeZone);
  useEffect(() => {
    if (zoneChosen || pinned.timeZone) return;
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zones.includes(here)) setZone(here);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <form ref={formRef} action={action} className="space-y-4">
      {/* Two to a row in the wide dialog, so the whole clock fits a laptop screen (Corwin). */}
      <div className="grid items-start gap-4 sm:grid-cols-2">
      <Field label="Business time zone" hint={pinned.timeZone ? onServer("BUSINESS_TIMEZONE") : "The working day, due dates, SLAs and every date on screen run on it."}>
        {pinned.timeZone ? <p className="text-sm font-medium">{timeZone}</p> : (
          <Select key={zone} name="timeZone" defaultValue={zone} required>
            {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Dialling region" hint={pinned.phoneRegion ? onServer("PHONE_REGION") : "The country a number typed without + is read as. NONE reads none. Changing it later means re-deriving stored numbers."}>
        {pinned.phoneRegion ? <p className="text-sm font-medium">{phoneRegion}</p> : (
          <Select name="phoneRegion" defaultValue={phoneRegion} required>
            {regions.map((code) => <option key={code} value={code}>{regionName(code)}</option>)}
          </Select>
        )}
      </Field>
      <fieldset className="space-y-2 sm:col-span-2">
        <legend className="text-sm font-semibold">Working days</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {weekdaysInOrder(weekStart).map((day) => [day, DAY_NAMES[day]!] as const).map(([day, label]) => (
            <label key={day} className="flex items-center gap-2 text-sm">
              {pinned.week ? null : <input type="checkbox" name="week" value={day} defaultChecked={week.includes(day)} className={checkCls} />}
              <span className={pinned.week && !week.includes(day) ? "text-muted-foreground line-through" : undefined}>{label}</span>
            </label>
          ))}
        </div>
        {pinned.week ? null : <input type="hidden" name="weekShown" value="1" />}
        <p className="text-xs leading-relaxed text-muted-foreground">
          {pinned.week ? onServer("BUSINESS_WEEK") : "No SLA or business-day deadline falls on a day off, and reports average over the days you work."}
        </p>
      </fieldset>
      <Field label="Week starts on" hint={pinned.weekStart ? onServer("BUSINESS_WEEK_START") : "Where this week and last week begin in every period menu, a report by week, the calendars and the date picker."}>
        {pinned.weekStart ? <p className="text-sm font-medium">{LONG_NAMES[weekStart]}</p> : (
          <Select name="weekStart" defaultValue={String(weekStart)} required>
            {weekdaysInOrder(1).map((day) => <option key={day} value={day}>{LONG_NAMES[day]}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Working hours" hint={pinned.hours ? onServer("BUSINESS_HOURS") : "On the business time zone's clock. The first-response SLA and same-day deadlines fall due at the close."}>
        {pinned.hours ? <p className="text-sm font-medium">{hours.start}–{hours.end}</p> : (
          <div className="flex items-center gap-2">
            <Input name="hoursStart" type="time" required defaultValue={hours.start} aria-label="Opens" />
            <span aria-hidden>to</span>
            <Input name="hoursEnd" type="time" required defaultValue={hours.end} aria-label="Closes" />
          </div>
        )}
      </Field>
      <Field className="sm:col-span-2" label="Public holidays" hint={pinned.holidays ? onServer("BUSINESS_HOLIDAYS") : "YYYY-MM-DD, comma-separated, e.g. 2026-12-25, 2027-01-01. Each is closed like a day off. Dates do not recur, so list each year's."}>
        {pinned.holidays ? <p className="text-sm font-medium">{holidays.join(", ") || "None"}</p> : (
          <Input name="holidays" defaultValue={holidays.join(", ")} placeholder="None" />
        )}
      </Field>
      </div>
      <ModalFooter label="Save" pendingLabel="Saving…" error={state.error} />
    </form>
  );
}
