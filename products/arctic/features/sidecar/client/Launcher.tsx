"use client";

import type { RefObject } from "react";
import { cn } from "@/lib/utils";
import { ArcticMark } from "@/components/Logo";
import { Button } from "@brand/react/controls";
import { useBrand } from "@/components/Providers";
import { sidecarName } from "@/lib/assistant";

interface Props {
  open: boolean;
  onToggle: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

/** Lazily loaded by the private distribution registry only after server opt-in. */
export function SidecarLauncher({ open, onToggle, triggerRef }: Props) {
  const brand = useBrand();
  return (
    <Button
      ref={triggerRef}
      variant="ghost"
      size="sm"
      className={cn(
        "group/sidecar relative isolate overflow-hidden rounded-full border px-2.5 pr-3 font-semibold tracking-[-0.01em] shadow-sm",
        open
          ? "border-selected bg-accent-soft text-accent-ink"
          : "border-border bg-surface text-foreground hover:border-accent hover:bg-accent-soft",
      )}
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="meeting-sidecar"
      aria-label={`${open ? "Close" : "Open"} ${sidecarName(brand)}`}
    >
      {/* A small owned device rather than a generic panel glyph: the product's
          fox is the call, the offset satellite is its quiet second room. */}
      <span aria-hidden="true" className="relative grid h-5 w-6 shrink-0 place-items-center">
        <span
          className={cn(
            "absolute inset-[1px] rounded-[48%] border border-accent/40 transition-transform motion-reduce:transition-none",
            open ? "rotate-[155deg]" : "-rotate-[24deg] group-hover/sidecar:rotate-[8deg]",
          )}
        >
          <span className="absolute -right-[3px] top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full border border-surface bg-accent shadow-sm" />
        </span>
        <span
          className={cn(
            "relative z-10 grid h-[18px] w-[18px] place-items-center rounded-full border border-border bg-surface transition-transform motion-reduce:transition-none",
            open && "translate-x-0.5",
          )}
        >
          <ArcticMark size={14} />
        </span>
      </span>
      <span>{brand.assistantName ?? "Sidecar"}</span>
    </Button>
  );
}
