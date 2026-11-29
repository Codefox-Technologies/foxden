import { originFor } from "@codefox/shared/apps/registry.ts";
import { libraryClientSpacePath } from "@codefox/shared/contracts/library-fennec.ts";

/**
 * "Open in Vulpes": the contact's company client space in Library, where Fennec's own company record links
 * (`/clients/<Fennec company id>`). Built here from Library's configured origin and the id Fennec gave, never from a
 * URL the answer carried. Null with no http(s) Library origin or no company id, and then no link is drawn.
 */
export function libraryClientSpaceUrl(companyId: string | null | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!companyId) return null;
  const origin = originFor("library", env);
  return origin && /^https?:\/\//i.test(origin) ? `${origin}${libraryClientSpacePath(companyId)}` : null;
}
