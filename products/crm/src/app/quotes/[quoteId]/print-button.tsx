"use client";

import { Printer } from "lucide-react";
import { buttonClass } from "@brand/react/controls";

export function PrintButton({ label }: { label: string }) {
  return (
    <button type="button" onClick={() => window.print()} className={buttonClass({ variant: "primary", size: "sm" })}>
      <Printer className="size-4" aria-hidden />
      {label}
    </button>
  );
}
