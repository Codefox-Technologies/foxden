/** `Hot deals` is `hot_deals`, suffixed until free among the shared keys. */
export function sharedKeyFor(name: string, taken: ReadonlySet<string>): string {
  let base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `view${base ? `_${base}` : ""}`;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}
