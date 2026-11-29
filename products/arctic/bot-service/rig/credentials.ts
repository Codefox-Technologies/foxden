/**
 * Parse a rig-account credential file (~/.config/codefox-rig/<account>.env).
 *
 * Mirrors tier2-signin.sh's reader exactly — parse, do NOT source: a password
 * is arbitrary bytes, and sourcing let a literal '<' become a shell redirect
 * (real failure, 2026-07-31), while '`' or '$(' would have EXECUTED. Split on
 * the first '=' only, strip at most one layer of matching quotes, no eval.
 *
 * Values never reach argv or logs — callers hand them to docker via a bare
 * `-e NAME` with the value in the CLI's environment.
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
