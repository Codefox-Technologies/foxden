"use client";

import { Field, Select } from "@brand/react/controls";
import { useEffect, useState } from "react";

/** The browser's time zone and the country that keeps it. Not its language: most of the world's say US. */
function guess(codes: readonly string[]): { country: string; timeZone: string } {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const country = codes.find((code) => {
    const region = new Intl.Locale("und", { region: code }) as Intl.Locale & { getTimeZones?: () => string[] | undefined };
    return region.getTimeZones?.()?.includes(timeZone);
  });
  return { country: country ?? "", timeZone };
}

/** Drawn by the server: a browser names a few countries and zones differently. */
export interface WhereChoices {
  countries: { code: string; name: string }[];
  zones: string[];
}

/** With `suggest`, a field nobody has set starts at what the browser says. */
export function WhereFields({ country, timeZone, choices: { countries, zones }, suggest = false }: { country: string | null; timeZone: string | null; choices: WhereChoices; suggest?: boolean }) {
  const [value, setValue] = useState({ country: country ?? "", timeZone: timeZone ?? "" });
  useEffect(() => {
    if (!suggest) return;
    const found = guess(countries.map((c) => c.code));
    // The server cannot know the browser's zone, so the first paint is empty and this fills what is still empty.
    setValue((now) => ({ country: now.country || found.country, timeZone: now.timeZone || found.timeZone }));
  }, [suggest, countries]);
  const listed = value.timeZone && !zones.includes(value.timeZone) ? [value.timeZone, ...zones] : zones;
  return (
    <>
      <Field label="Country" hint="How a phone number without its country code is read.">
        <Select name="country" value={value.country} onChange={(event) => setValue({ ...value, country: event.target.value })}>
          <option value="">Not set</option>
          {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
        </Select>
      </Field>
      <Field label="Time zone" hint="When your day starts and ends, in reports and reminders.">
        <Select name="timeZone" value={value.timeZone} onChange={(event) => setValue({ ...value, timeZone: event.target.value })}>
          <option value="">Not set</option>
          {listed.map((zone) => <option key={zone} value={zone}>{zone.replace(/_/g, " ")}</option>)}
        </Select>
      </Field>
    </>
  );
}
