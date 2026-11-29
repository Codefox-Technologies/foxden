import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { features } from "@/config/env";

/**
 * Route guard for the `catalogue` module.
 *
 * A layout rather than a line in every page: it wraps every nested route, so
 * the catalogue or its importer cannot be reached by typing the URL when the module is
 * off. Hiding the sidebar entry is presentation; this is the refusal.
 */
export default function CatalogueLayout({ children }: { children: ReactNode }) {
  if (!features.module("catalogue")) notFound();
  return children;
}
