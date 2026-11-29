/**
 * The pure predicates over the shared environment, with no import at all (no zod): the CLI compiles shared sources
 * without `packages/shared/node_modules`, and `contracts/config-state.ts` has to run there. `env/index.ts`
 * re-exports each of them, so a product's import is unchanged.
 */

/** True when both halves are set, false when neither is. Half is a config error. */
export function googleOAuthConfigured(e: {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}): boolean {
  return Boolean(e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET);
}

/**
 * The registration, or `null` unless the client pair is set: the same two keys Google needs, so the Microsoft door
 * opens on the same terms as the Google one. Tenant ids are comma- or space-separated, lowercased.
 *
 * **An empty tenant list is not "everyone".** It means no directory is admitted wholesale: a verified account from
 * any work or school directory is then held to the same rule as a verified Google account (the product's sign-in
 * domains, an invitation, or an account it already knows), because `xms_edov` proves the tenant owns the address's
 * domain, which is what `email_verified` proves for Google. A listed tenant still admits its members directly.
 */
export function entraCredentials(e: {
  ENTRA_CLIENT_ID?: string;
  ENTRA_CLIENT_SECRET?: string;
  ENTRA_ALLOWED_TENANTS?: string;
}): { clientId: string; clientSecret: string; allowedTenants: string[] } | null {
  const allowedTenants = (e.ENTRA_ALLOWED_TENANTS ?? "")
    .split(/[,\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (!e.ENTRA_CLIENT_ID || !e.ENTRA_CLIENT_SECRET) return null;
  return { clientId: e.ENTRA_CLIENT_ID, clientSecret: e.ENTRA_CLIENT_SECRET, allowedTenants };
}

/** True when the client pair is set, as for Google. Half a pair is off. */
export function entraConfigured(e: Parameters<typeof entraCredentials>[0]): boolean {
  return entraCredentials(e) !== null;
}

/** Normalized, lowercased sign-in domains (`@codefox.ai` and `codefox.ai` are the same). */
export function allowedEmailDomains(value: string): string[] {
  return value
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
}

/**
 * The mail backend. An explicit `EMAIL_BACKEND` still wins, so a box that turned
 * mail off with a key present stays off; otherwise the credential that is set
 * decides, Resend first.
 */
export function inferEmailBackend(env: Record<string, string | undefined>): "smtp" | "resend" | "none" {
  const explicit = env.EMAIL_BACKEND?.trim();
  if (explicit === "smtp" || explicit === "resend" || explicit === "none") return explicit;
  if (env.RESEND_API_KEY?.trim()) return "resend";
  if (env.SMTP_URL?.trim()) return "smtp";
  return "none";
}
