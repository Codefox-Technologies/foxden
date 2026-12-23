import type { Metadata } from "next";
import { env } from "@/lib/config/env";

function genericOgImageUrl(): string {
  return `${env().FORMS_ORIGIN}/api/public/og/_generic`;
}

/** A respondent is on someone else's form, so everything the root layout says about Pampas is replaced here. */
export function respondentMetadata(page: { title: string; description?: string | null; image?: string; icon?: string }): Metadata {
  const description = page.description?.trim() || null;
  const images = [page.image ?? genericOgImageUrl()];
  return {
    title: { absolute: page.title },
    description,
    applicationName: null,
    openGraph: { type: "website", title: page.title, ...(description ? { description } : {}), images },
    twitter: { card: page.image ? "summary_large_image" : "summary", title: page.title, ...(description ? { description } : {}), images },
    ...(page.icon ? { icons: { icon: page.icon } } : {}),
  };
}

/** The neutral head for a respondent page that must not name its form (a token page, a gated form). */
export function genericOgMetadata(title = "Form"): Metadata {
  return respondentMetadata({ title });
}
