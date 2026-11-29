import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { features } from "@/config/env";
import { PageSwitch } from "../page-switch";

/**
 * Route guard for the `sequences` module.
 *
 * A layout rather than a line in every page: it wraps every nested route, so
 * a sequence or its steps cannot be reached by typing the URL when the module is
 * off. Hiding the sidebar entry is presentation; this is the refusal.
 * An admin switching the page off in Settings, Pages hides it without the 404.
 */
export default function SequencesLayout({ children }: { children: ReactNode }) {
  if (!features.module("sequences")) notFound();
  return <PageSwitch page="sequences">{children}</PageSwitch>;
}
