"use client";

import { useState, type ComponentProps } from "react";
import { Disclosure } from "@/components/ui";

/**
 * The starting state is read once: a form that starts open stops being the next thing to do the moment it is
 * saved, and would otherwise shut over its own "Saved" notice.
 */
export function StickyDisclosure({ defaultOpen = false, ...props }: ComponentProps<typeof Disclosure>) {
  const [open] = useState(defaultOpen);
  return <Disclosure {...props} defaultOpen={open} />;
}
