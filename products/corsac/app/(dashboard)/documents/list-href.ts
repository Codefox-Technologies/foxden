export type Kind = "document" | "template";

/** Its own module so the filter menu, a client component, builds the same URLs the page's tabs do. */
export function listHref(
  kind: Kind,
  { test = false, owner = "", batch = "", status = "" }: { test?: boolean; owner?: string; batch?: string; status?: string } = {},
): string {
  const q = new URLSearchParams();
  if (kind === "template") q.set("kind", kind);
  if (test) q.set("test", "1");
  if (owner) q.set("owner", owner);
  if (batch) q.set("batch", batch);
  if (status) q.set("status", status);
  const query = q.toString();
  return query ? `/documents?${query}` : "/documents";
}
