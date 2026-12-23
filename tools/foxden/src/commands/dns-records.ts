/**
 * The DNS records a person has to make for a domain, one rule for `foxden install` and `foxden settings domain`: every
 * product is a name under the domain, so one wildcard `*.<domain>` covers them all, and only a name that already
 * has a record of its own pointing elsewhere needs a row of its own (that record wins over the wildcard).
 */
export interface RecordRow {
  name: string;
  value: string;
  note: string;
}

/** `behind`: the names that do not reach the box; `found` is what each resolves to now (`[]` or `null`: nothing). */
export function recordRows(
  domain: string,
  behind: ReadonlyArray<{ name: string; found: readonly string[] | null }>,
  target: string,
  /** The wildcard already points at the box: only the names whose own record wins over it are left to fix. */
  wildcardLive = false,
): RecordRow[] {
  // A box that answers on the domain itself (one name, not one per product) has nothing a wildcard would cover.
  if (behind.some((s) => s.name === domain)) {
    return behind.map((s) => ({ name: s.name, value: target, note: s.found !== null && s.found.length > 0 ? `now points at ${s.found.join(", ")}` : "no record yet" }));
  }
  const own = behind.filter((s) => s.found !== null && s.found.length > 0);
  return [
    ...(wildcardLive ? [] : [{ name: `*.${domain}`, value: target, note: "one record covers every app" }]),
    ...own.map((s) => ({ name: s.name, value: target, note: `now points at ${s.found!.join(", ")}; change it, it wins over the wildcard` })),
  ];
}
