import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { features } from "@/config/env";

/**
 * The refusal when the `catalogue` module is off: a layout wraps every nested route, so typing the URL
 * does not get past it.
 */
export default function CatalogueLayout({ children }: { children: ReactNode }) {
  if (!features.module("catalogue")) notFound();
  return children;
}
