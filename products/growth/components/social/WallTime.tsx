"use client";

import type { ComponentProps } from "react";
import { DateTimeField } from "@/packages/brand/react/DateField";
import { LocaleProvider } from "@/packages/brand/react/locale";
import type { MessageOverrides } from "@/packages/brand/react/locale-defaults";

/** Without the library's middle dot ("24-hour clock, Europe/London time"). */
const WORDS: MessageOverrides = { dates: { clockHint: (zone: string) => `24-hour clock, ${zone} time.` } };

/** On the viewer's clock. */
export function WallTime(props: ComponentProps<typeof DateTimeField>) {
  return (
    <LocaleProvider messages={WORDS}>
      <DateTimeField label="Day" {...props} />
    </LocaleProvider>
  );
}
