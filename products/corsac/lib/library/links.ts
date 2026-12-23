import { originFor } from "@codefox/shared/apps/registry.ts";

/**
 * Built from the stored page id and the configured origin, never from an address a reply carried, so nothing
 * stored can point a link off the suite. Null when either is missing or the id is not one Library would have
 * made.
 */
export function libraryPageHref(pageId: string | null | undefined, e: Record<string, string | undefined> = process.env): string | null {
  const id = (pageId ?? "").trim();
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
  const origin = originFor("library", e);
  return origin ? `${origin}/p/${encodeURIComponent(id)}` : null;
}

const SOURCE_RECORDS = [
  { app: "fennec", kind: "deal", label: "Open in Customers", path: "/deals/" },
  { app: "growth", kind: "testimonial", label: "Open in Marketing", path: "/reviews/testimonials/" },
  { app: "sechura", kind: "record", label: "Open in Work", path: "/records/" },
] as const;

/**
 * Built from the stored reference and the configured origin, never from an address a request carried. Null
 * when either is missing or unknown.
 */
export function sourceRecordHref(
  source: { app: string | null | undefined; kind: string | null | undefined; id: string | null | undefined },
  e: Record<string, string | undefined> = process.env,
): { app: string; label: string; href: string } | null {
  const id = (source.id ?? "").trim();
  const record = SOURCE_RECORDS.find((r) => r.app === source.app && r.kind === source.kind);
  if (!record || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
  const origin = originFor(record.app, e);
  return origin ? { app: record.app, label: record.label, href: `${origin}${record.path}${encodeURIComponent(id)}` } : null;
}
