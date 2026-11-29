"use client";

import { useState, type ComponentProps } from "react";
import { Disclosure } from "@/components/ui";

/**
 * A Disclosure whose starting state is read once. A form that starts open because it is the next thing to do (no AI
 * provider yet) stops being that the moment it is saved, and the page that re-renders with the reason gone would
 * otherwise shut the section over the form's own "Saved" notice.
 */
export function StickyDisclosure({ defaultOpen = false, ...props }: ComponentProps<typeof Disclosure>) {
  const [open] = useState(defaultOpen);
  return <Disclosure {...props} defaultOpen={open} />;
}
