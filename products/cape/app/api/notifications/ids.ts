/** The `{ ids: string[] }` body both feed mutations take; absent or unreadable means all of them (as Pampas' feed). */
export async function idsOf(req: Request): Promise<string[] | undefined> {
  const body = (await req.json().catch(() => null)) as { ids?: unknown } | null;
  return Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, 500) : undefined;
}
