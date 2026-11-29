import { originFor } from "@codefox/shared/apps/registry.ts";

/**
 * Where a signed document's filed copy opens in Vulpes Library: `<Library origin>/p/<page id>`, Library's page
 * route. Built from the stored page id and the configured origin (`LIBRARY_ORIGIN`, or the apex), never from an
 * address a reply carried, so nothing stored can point a link off the suite. Null while either is missing, or
 * when the id is not one Library would have made.
 */
export function libraryPageHref(pageId: string | null | undefined, e: Record<string, string | undefined> = process.env): string | null {
  const id = (pageId ?? "").trim();
  if (!id || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
  const origin = originFor("library", e);
  return origin ? `${origin}/p/${encodeURIComponent(id)}` : null;
}

/**
 * Where the record a document was made for opens in its own app. Only a Fennec deal today:
 * `<Fennec origin>/deals/<deal id>`. Built from the stored reference and the configured origin, never from an
 * address a request carried. Null while either is missing, or when the reference is not one Fennec made.
 */
export function sourceRecordHref(
  source: { app: string | null | undefined; kind: string | null | undefined; id: string | null | undefined },
  e: Record<string, string | undefined> = process.env,
): { label: string; href: string } | null {
  const id = (source.id ?? "").trim();
  if (source.app !== "fennec" || source.kind !== "deal" || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return null;
  const origin = originFor("fennec", e);
  return origin ? { label: "Open in Fennec", href: `${origin}/deals/${encodeURIComponent(id)}` } : null;
}
