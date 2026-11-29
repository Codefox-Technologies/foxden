const IMAGE_DATA = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,/i;

function usable(value: unknown, data: boolean): string | null {
  if (typeof value !== "string") return null;
  if (IMAGE_DATA.test(value)) return data ? value : null;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return value;
  } catch { /* A malformed stored candidate falls through to the next one. */ }
  return null;
}

/** Read only image candidates from stored brand kits, which may predate this shape. */
export function companyLogo(kit: unknown): string | null {
  if (!kit || typeof kit !== "object" || !("logo" in kit)) return null;
  const logo = kit.logo;
  if (!logo || typeof logo !== "object") return null;
  const field = (key: string) => (key in logo ? (logo as Record<string, unknown>)[key] : undefined);
  // A kit read since marks shipped has had every image checked: its mark, else
  // a logo service's link, else initials. Its unchecked url and data are not shown.
  if ("mark" in logo) return (IMAGE_DATA.test(String(field("mark"))) ? (field("mark") as string) : null) ?? usable(field("hotlink"), false);
  for (const key of ["data", "url", "faviconUrl"] as const) {
    const value = usable(field(key), true);
    if (value) return value;
  }
  return null;
}
