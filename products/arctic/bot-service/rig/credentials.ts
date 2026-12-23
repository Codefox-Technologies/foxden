/**
 * Parse, never source: a password is arbitrary bytes, and a shell would run '`' or '$(' in it. Split on the
 * first '=' only and strip at most one layer of quotes. Values never reach argv or logs: callers hand them to
 * docker as a bare `-e NAME`.
 */
export function rigPasswordFromEnv(content: string, account: string): string {
  const specificKey = `${account.toUpperCase().replace(/-/g, "_")}_PASSWORD`;
  let password = "";
  for (const rawLine of content.split("\n")) {
    const line = rawLine.replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq);
    if (!/^[A-Za-z0-9_]+$/.test(key)) continue;
    if (key !== specificKey && key !== "RIG_ACCOUNT_PASSWORD") continue;
    let value = line.slice(eq + 1);
    if (/^".*"$/.test(value)) value = value.slice(1, -1);
    else if (/^'.*'$/.test(value)) value = value.slice(1, -1);
    password = value;
  }
  return password;
}
