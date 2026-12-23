"use client";

import { useRouter } from "next/navigation";
import { Picker } from "@/packages/brand/react/Picker";

/** In Fennec's time zone. */
export function RevenuePeriodPicker({ options, value, base }: { options: ReadonlyArray<{ value: string; label: string }>; value: string; base: string }) {
  const router = useRouter();
  return (
    <span className="growth-rv-period">
      <Picker aria-label="Period" value={value} search={false} options={[...options]} onValueChange={(period) => router.push(`${base}${base.includes("?") ? "&" : "?"}period=${encodeURIComponent(period)}`)} />
    </span>
  );
}
