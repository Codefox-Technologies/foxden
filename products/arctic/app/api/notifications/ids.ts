/**
 * The ids a bell's mark-read or clear names: `{ ids: string[] }` names that
 * set, and an absent, empty or unreadable body means every row. Strings only;
 * anything else in the list is dropped, as Corsac's routes do.
 */
export async function idsOf(req: Request): Promise<string[] | undefined> {
  try {
    const body = (await req.json()) as { ids?: unknown };
    return Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string") : undefined;
  } catch {
    return undefined;
  }
}
