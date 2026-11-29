/**
 * The database's own words for a refused statement. drizzle wraps a postgres error in a
 * DrizzleQueryError ("Failed query: ...") with the original as `cause`, so match the whole chain.
 */
export function dbRefusal(pattern: RegExp): (e: unknown) => boolean {
  return (e) => {
    const err = e as { message?: string; cause?: { message?: string } };
    return pattern.test(`${err?.message ?? ""} ${err?.cause?.message ?? ""}`);
  };
}
