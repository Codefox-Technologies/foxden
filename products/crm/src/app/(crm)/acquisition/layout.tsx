import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { features } from "@/config/env";
import { PageSwitch } from "../page-switch";

/**
 * Route guard for the `acquisition` module.
 *
 * A layout rather than a line in every page: it wraps every nested route, so
 * any campaign, prospect or run page cannot be reached by typing the URL when the module is
 * off. Hiding the sidebar entry is presentation; this is the refusal.
 * An admin switching the page off in Settings, Pages hides it without the 404.
 */
export default function AcquisitionLayout({ children }: { children: ReactNode }) {
  if (!features.module("acquisition")) notFound();
  return <PageSwitch page="acquisition">{children}</PageSwitch>;
}
