"use client";

import { useEffect, useRef, useState } from "react";
import { cx } from "@/components/ui";

export function ClampedText({ text, more, less, className }: { text: string; more: string; less: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && !open) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={cx(className, !open && "line-clamp-4")}>{text}</p>
      {cut || open ? (
        <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-xs font-medium text-accent-700 hover:text-accent-800">
          {open ? less : more}
        </button>
      ) : null}
    </>
  );
}
