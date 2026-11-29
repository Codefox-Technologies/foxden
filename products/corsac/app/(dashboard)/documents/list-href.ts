export type Kind = "document" | "template";

/** Every filter lives in the URL, so each link carries the others along.
    Documents is the default view, so its links stay bare (/documents); only
    the template view carries `?kind=template`, matching the sidebar's two
    destinations. A bulk batch rides along as `batch`. Its own module so the
    filter menu, a client component, can build the same URLs the page's links
    do. */
export function listHref(
  kind: Kind,
  test: boolean,
  owner: string,
  level: string,
  batch = "",
  status = "",
): string {
  const q = new URLSearchParams();
  if (kind === "template") q.set("kind", kind);
  if (test) q.set("test", "1");
  if (owner) q.set("owner", owner);
  if (level) q.set("level", level);
  if (batch) q.set("batch", batch);
  // Documents only: a template has no lifecycle to filter by.
  if (status && kind === "document") q.set("status", status);
  const query = q.toString();
  return query ? `/documents?${query}` : "/documents";
}
