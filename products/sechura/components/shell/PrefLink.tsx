"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { setPreferenceAction } from "@/app/(work)/settings/preferences-actions";

/** Saved on the click, never on the page's render: a prefetched link must not choose for anyone. */
export function PrefLink({ pref, onClick, ...props }: ComponentProps<typeof Link> & { pref: { key: string; value: unknown } }) {
  return <Link {...props} onClick={(e) => { onClick?.(e); void setPreferenceAction(pref.key, pref.value); }} />;
}
