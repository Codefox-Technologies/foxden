"use client";

import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "@/packages/brand/react/Toaster";
import { planNoteWords } from "@/lib/plans/words";

/**
 * Toasts the reason and takes `?plan_note=` (`withPlanNote`) off the address, so a reload does not say
 * it again.
 */
export function PlanNote() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const note = params.get("plan_note");
  useEffect(() => {
    const words = planNoteWords(note);
    if (!words) return;
    toast(words.title, { tone: "danger", description: words.body, duration: Infinity });
    const rest = new URLSearchParams(params.toString());
    rest.delete("plan_note");
    const query = rest.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [note]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
