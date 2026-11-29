"use client";

import { Printer } from "lucide-react";
import { buttonClass } from "@brand/react/controls";

/**
 * The whole PDF story. `window.print()` is the native platform feature the
 * plan's "rendered PDF from a template" needs: Chrome's print dialog has
 * "Save as PDF" in it, and the print stylesheet decides what lands on the page.
 */
export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" onClick={() => window.print()} className={buttonClass({ variant: "primary", size: "sm" })}>
      <Printer className="size-4" aria-hidden />
      {label}
    </button>
  );
}
