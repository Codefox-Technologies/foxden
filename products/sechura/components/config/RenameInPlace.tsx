"use client";

import { InlineTitle } from "@/components/ui/InlineTitle";
import { toast } from "@/packages/brand/react/Toaster";

/** `save` answers null when saved, false when the rename waits for someone's approval, or the refusal's words. */
export function RenameInPlace({ value, label, save, Tag = "span" }: {
  value: string; label: string; save: (name: string) => Promise<string | null | false>; Tag?: "h2" | "span";
}) {
  return (
    <InlineTitle value={value} label={label} Tag={Tag} onSave={async (next) => {
      const r = await save(next);
      if (r === false) toast("Sent for approval: the new name shows once it's approved.", { tone: "success" });
      return r;
    }} />
  );
}
